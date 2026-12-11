const { runStaticAnalysis } = require("../utils/staticAnalysis");
const { analyzeCodeWithAI } = require("../utils/aiAnalysis");

const rooms = {};
const aiCache = new Map();

const MAX_USERS_PER_ROOM = 10;
const MAX_VIDEO_USERS_PER_ROOM = 4;
const MAX_CODE_SIZE = 200000;
const MAX_MESSAGE_LENGTH = 500;
const MAX_MESSAGES_PER_ROOM = 100;
const CURSOR_THROTTLE_MS = 80;
const AI_CACHE_LIMIT = 100;
// Run AI analysis only after people stop typing for this long (saves Groq quota)
const AI_DEBOUNCE_MS = Number(process.env.AI_DEBOUNCE_MS || 2500);
const SUPPORTED_LANGUAGES = new Set(["javascript", "python", "cpp", "java"]);

const lastCursorEmit = new Map();

function getRoom(roomId) {
  return rooms[roomId];
}

function ensureRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      code: "",
      language: "javascript",
      users: [],
      cursors: {},
      videoUsers: new Set(),
      messages: [],
      aiTimer: null,
    };
  }
  return rooms[roomId];
}

function safeCacheSet(key, value) {
  if (aiCache.size >= AI_CACHE_LIMIT) {
    const firstKey = aiCache.keys().next().value;
    aiCache.delete(firstKey);
  }
  aiCache.set(key, value);
}

function removeUserFromRoom(roomId, socketId) {
  const room = rooms[roomId];
  if (!room) return;

  room.users = room.users.filter((u) => u.id !== socketId);
  delete room.cursors[socketId];
  room.videoUsers.delete(socketId);

  // Free the room's memory once everyone has left
  if (room.users.length === 0 && room.videoUsers.size === 0) {
    clearTimeout(room.aiTimer);
    delete rooms[roomId];
  }
}

function scheduleAnalysis(io, roomId) {
  const room = getRoom(roomId);
  if (!room) return;

  clearTimeout(room.aiTimer);
  room.aiTimer = setTimeout(async () => {
    const current = getRoom(roomId);
    if (!current) return;

    const code = current.code;
    const language = current.language;
    const cacheKey = `${language}::${code}`;

    if (aiCache.has(cacheKey)) {
      io.to(roomId).emit("ai-suggestions", aiCache.get(cacheKey));
      return;
    }

    try {
      const staticIssues = runStaticAnalysis(code, language);
      const aiIssues = await analyzeCodeWithAI(code, language);
      const issues = [...staticIssues, ...aiIssues];

      safeCacheSet(cacheKey, issues);

      // Only send if the code hasn't changed while we were waiting for the AI
      if (getRoom(roomId) && getRoom(roomId).code === code) {
        io.to(roomId).emit("ai-suggestions", issues);
      }
    } catch (error) {
      console.error("AI suggestion error:", error.message);
      io.to(roomId).emit("ai-suggestions", []);
    }
  }, AI_DEBOUNCE_MS);
}

module.exports = (io, socket) => {
  // Only accept room events from sockets that actually joined that room
  const inRoom = (roomId) => roomId && socket.data.roomId === roomId;

  socket.on("join-room", ({ roomId, username } = {}) => {
    if (!roomId || typeof roomId !== "string" || roomId.length > 100) return;

    // Leave the previous room first, so no "ghost" users are left behind
    const previousRoomId = socket.data.roomId;
    if (previousRoomId && previousRoomId !== roomId) {
      socket.leave(previousRoomId);
      removeUserFromRoom(previousRoomId, socket.id);
      if (rooms[previousRoomId]) {
        socket.to(previousRoomId).emit("user-left", socket.id);
        io.to(previousRoomId).emit("users-update", rooms[previousRoomId].users);
      }
    }

    const room = ensureRoom(roomId);
    const alreadyJoined = room.users.some((u) => u.id === socket.id);

    if (!alreadyJoined && room.users.length >= MAX_USERS_PER_ROOM) {
      socket.emit("room-full", {
        message: `Room full. Max ${MAX_USERS_PER_ROOM} users allowed.`,
      });
      return;
    }

    const cleanUsername =
      typeof username === "string" && username.trim()
        ? username.trim().slice(0, 30)
        : "Guest";

    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.username = cleanUsername;

    if (!alreadyJoined) {
      room.users.push({ id: socket.id, name: cleanUsername });
    }

    socket.emit("init", {
      code: room.code,
      language: room.language,
      users: room.users,
      cursors: room.cursors,
      messages: room.messages,
    });

    socket.to(roomId).emit("user-joined", {
      id: socket.id,
      name: cleanUsername,
    });

    io.to(roomId).emit("users-update", room.users);
  });

  socket.on("code-change", ({ roomId, code, cursor } = {}) => {
    if (!inRoom(roomId)) return;
    const room = getRoom(roomId);
    if (!room) return;
    if (typeof code !== "string") return;
    if (code.length > MAX_CODE_SIZE) return;

    room.code = code;

    if (
      cursor &&
      typeof cursor.lineNumber === "number" &&
      typeof cursor.column === "number"
    ) {
      room.cursors[socket.id] = cursor;
    }

    socket.to(roomId).emit("code-update", {
      code,
      cursor,
      cursorId: socket.id,
    });

    scheduleAnalysis(io, roomId);
  });

  socket.on("cursor-change", ({ roomId, cursor } = {}) => {
    if (!inRoom(roomId)) return;
    const room = getRoom(roomId);
    if (!room || !cursor) return;

    if (
      typeof cursor.lineNumber !== "number" ||
      typeof cursor.column !== "number"
    ) {
      return;
    }

    const now = Date.now();
    const last = lastCursorEmit.get(socket.id) || 0;

    if (now - last < CURSOR_THROTTLE_MS) return;

    lastCursorEmit.set(socket.id, now);
    room.cursors[socket.id] = cursor;

    socket.to(roomId).emit("cursor-update", {
      cursorId: socket.id,
      cursor,
    });
  });

  socket.on("language-change", ({ roomId, language } = {}) => {
    if (!inRoom(roomId)) return;
    const room = getRoom(roomId);
    if (!room) return;
    if (!SUPPORTED_LANGUAGES.has(language)) return;

    room.language = language;
    socket.to(roomId).emit("language-update", language);
    scheduleAnalysis(io, roomId);
  });

  // The frontend sends { roomId, text }; older code sent { roomId, message }
  socket.on("send-message", ({ roomId, text, message } = {}) => {
    if (!inRoom(roomId)) return;
    const room = getRoom(roomId);
    if (!room) return;

    const body = typeof text === "string" ? text : message;
    if (typeof body !== "string" || !body.trim()) return;

    const sender = room.users.find((u) => u.id === socket.id);

    const chatMessage = {
      user: sender ? sender.name : socket.data.username || "Guest",
      text: body.trim().slice(0, MAX_MESSAGE_LENGTH),
      time: new Date().toISOString(),
    };

    room.messages.push(chatMessage);

    if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
      room.messages.shift();
    }

    io.to(roomId).emit("receive-message", chatMessage);
  });

  socket.on("join-video", (roomId) => {
    if (!inRoom(roomId)) return;
    const room = getRoom(roomId);
    if (!room) return;

    if (!room.videoUsers.has(socket.id)) {
      if (room.videoUsers.size >= MAX_VIDEO_USERS_PER_ROOM) {
        socket.emit("video-room-full", {
          message: `Video room full. Max ${MAX_VIDEO_USERS_PER_ROOM} users allowed.`,
        });
        return;
      }

      room.videoUsers.add(socket.id);
    }

    const allVideoUsers = Array.from(room.videoUsers);
    const otherUsers = allVideoUsers.filter((id) => id !== socket.id);

    socket.emit("all-users", otherUsers);
    socket.to(roomId).emit("user-joined-video", socket.id);
  });

  // WebRTC signalling: only relay between people in the same room
  const sameRoom = (otherId) => {
    const room = getRoom(socket.data.roomId);
    return Boolean(room && room.users.some((u) => u.id === otherId));
  };

  socket.on("sending-signal", ({ userToSignal, signal } = {}) => {
    if (!userToSignal || !signal || !sameRoom(userToSignal)) return;

    io.to(userToSignal).emit("receiving-signal", {
      signal,
      from: socket.id,
    });
  });

  socket.on("returning-signal", ({ signal, to } = {}) => {
    if (!to || !signal || !sameRoom(to)) return;

    io.to(to).emit("signal-returned", {
      signal,
      from: socket.id,
    });
  });

  socket.on("disconnect", () => {
    const roomId = socket.data.roomId;

    lastCursorEmit.delete(socket.id);

    if (!roomId || !rooms[roomId]) return;

    removeUserFromRoom(roomId, socket.id);

    if (rooms[roomId]) {
      socket.to(roomId).emit("user-left", socket.id);
      io.to(roomId).emit("users-update", rooms[roomId].users);
    }
  });
};
