import React, { useEffect, useState, useRef } from "react";
import { useParams } from "react-router-dom";

import CodeEditor from "../components/CodeEditor";
import LanguageSelector from "../components/LanguageSelector";
import OutputConsole from "../components/OutputConsole";
import VideoCall from "../components/VideoCall";
import Timer from "../components/Timer";
import CodeAnalysisPanel from "../components/CodeAnalysisPanel";
import CodeRunner from "../components/CodeRunner";
import { socket } from "../socket";

// Phones and small tablets get a tabbed layout (Code / Call / Chat)
const MOBILE_QUERY = "(max-width: 768px)";
const FULL_HEIGHT =
  typeof CSS !== "undefined" && CSS.supports && CSS.supports("height", "100dvh")
    ? "100dvh" // follows the phone's address bar as it shows and hides
    : "100vh";

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== "undefined" && window.matchMedia(MOBILE_QUERY).matches
  );

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else mq.addListener(onChange); // older Safari
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", onChange);
      else mq.removeListener(onChange);
    };
  }, []);

  return isMobile;
}

const InterviewRoom = () => {
  const { roomId } = useParams();
  const [username] = useState("User-" + Math.floor(Math.random() * 1000));

  const [code, setCode] = useState("");
  const [language, setLanguage] = useState("javascript");
  const [output, setOutput] = useState("");
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [users, setUsers] = useState([]);

  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState("code");
  const [unreadChat, setUnreadChat] = useState(0);

  const chatRef = useRef(null);
  const consoleRef = useRef(null);
  const chatVisibleRef = useRef(true);
  chatVisibleRef.current = !isMobile || mobileTab === "chat";

  useEffect(() => {
    // Join room (and join again automatically after a dropped connection)
    const joinRoom = () => socket.emit("join-room", { roomId, username });
    joinRoom();
    socket.on("connect", joinRoom);

    // Clear old listeners
    const events = [
      "init",
      "language-update",
      "receive-message",
      "users-update",
      "code-update",
      "cursor-update",
      "user-joined",
    ];
    events.forEach((e) => socket.off(e));

    // INIT
    socket.on("init", (data) => {
      setCode(data.code || "");
      setLanguage(data.language || "javascript");
      setUsers(data.users || []);
      setMessages(data.messages || []);
    });

    // LANGUAGE UPDATE
    socket.on("language-update", setLanguage);

    // CODE UPDATE
    socket.on("code-update", ({ code: newCode }) => {
      setCode((prev) => (prev !== newCode ? newCode : prev));
    });

    // CURSOR UPDATE (for CodeEditor)
    socket.on("cursor-update", ({ cursorId, cursor }) => {
      // Optional: pass to CodeEditor via prop or event bus
    });

    // CHAT
    socket.on("receive-message", (msg) => {
      setMessages((prev) => [...prev, msg]);
      // On a phone, count messages that arrive while the Chat tab is closed
      if (!chatVisibleRef.current) setUnreadChat((n) => n + 1);
    });

    // USERS UPDATE
    socket.on("users-update", (data) => {
      setUsers(data || []);
    });

    // USER JOINED
    socket.on("user-joined", (user) => {
      setUsers((prev) =>
        prev.find((u) => u.id === user.id) ? prev : [...prev, user],
      );
    });

    return () => {
      events.forEach((e) => socket.off(e));
      socket.off("connect", joinRoom);
    };
  }, [roomId, username]);

  // Auto-scroll chat (also when the Chat tab is opened on a phone)
  useEffect(() => {
    if (chatRef.current)
      chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [messages, mobileTab]);

  // Opening the Chat tab marks messages as read
  useEffect(() => {
    if (!isMobile || mobileTab === "chat") setUnreadChat(0);
  }, [isMobile, mobileTab]);

  // On a phone, scroll down to the output after pressing Run Code
  useEffect(() => {
    if (!isMobile) return;
    const showOutput = () =>
      setTimeout(() => {
        if (consoleRef.current)
          consoleRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 50);
    document.addEventListener("run-code", showOutput);
    return () => document.removeEventListener("run-code", showOutput);
  }, [isMobile]);

  // Send chat
  const sendMessage = () => {
    if (!input.trim()) return;
    socket.emit("send-message", { roomId, text: input });
    setInput("");
  };

  // The same elements are used on desktop and on phones (only their styles
  // change), so the call, editor and chat keep running when the layout switches.
  const hidden = { display: "none" };
  const show = (tab, visibleStyle) =>
    !isMobile ? { display: "contents" } : mobileTab === tab ? visibleStyle : hidden;

  return (
    <div style={isMobile ? { ...styles.app, height: FULL_HEIGHT } : styles.app}>
      {/* Top Bar */}
      <div style={isMobile ? m.topBar : styles.topBar}>
        <div style={{ minWidth: 0, flex: isMobile ? "1 1 160px" : undefined }}>
          <div
            style={{
              fontSize: isMobile ? "18px" : "22px",
              fontWeight: "700",
              color: "#38bdf8",
            }}
          >
            🚀 CoderMeet
          </div>
          <div style={{ fontSize: "12px", color: "#94a3b8", ...(isMobile ? m.roomId : {}) }}>
            Room: {roomId}
          </div>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: isMobile ? "10px" : "16px",
            flexWrap: "wrap",
          }}
        >
          <Timer />
          <LanguageSelector
            language={language}
            setLanguage={setLanguage}
            roomId={roomId}
          />
        </div>
      </div>

      <div style={isMobile ? m.content : { flex: 1, display: "flex", overflow: "hidden" }}>
        {/* Sidebar (on a phone: the Call and Chat tabs) */}
        <div
          style={
            !isMobile
              ? styles.sidebar
              : mobileTab === "code"
                ? hidden
                : mobileTab === "chat"
                  ? { ...m.sidebar, height: "100%", display: "flex", flexDirection: "column" }
                  : m.sidebar
          }
        >
          <div style={show("call", m.callTab)}>
            <VideoCall roomId={roomId} username={username} users={users} />

            {/* Participants */}
            <div style={{ marginBottom: "10px" }}>
              <h4 style={{ color: "#38bdf8" }}>👥 Participants</h4>

              {(users || []).length === 0 ? (
                <div style={{ fontSize: "12px", color: "#64748b" }}>
                  No users yet
                </div>
              ) : (
                (users || []).map((u) => (
                  <div key={u.id} style={{ padding: "4px" }}>
                    👤 {u.name}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Chat */}
          <div style={show("chat", m.chatTab)}>
            <div style={styles.main}>
              <div
                ref={chatRef}
                style={{
                  flex: 1,
                  overflowY: "auto",
                  padding: "10px",
                  borderRadius: "10px",
                  background: "#0f172a",
                  fontSize: "13px",
                  marginBottom: "8px",
                }}
              >
                {(messages || []).map((msg, i) => (
                  <div key={i}>
                    <strong>{msg.user}</strong>: {msg.text}
                  </div>
                ))}
              </div>

              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && sendMessage()}
                  placeholder="Type message..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "8px",
                    background: "#353d61",
                    border: "1px solid #1e293b",
                    color: "#fff",
                    borderRadius: "20px",
                    // 16px stops iPhones from zooming in when the box is tapped
                    fontSize: isMobile ? "16px" : undefined,
                  }}
                />
                <button
                  onClick={sendMessage}
                  style={{
                    padding: "8px 14px",
                    background: "#384f40",
                    border: "none",
                    borderRadius: "6px",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  Send
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Editor + Console (on a phone: the Code tab) */}
        <div
          style={
            !isMobile
              ? {
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  padding: "12px",
                }
              : mobileTab === "code"
                ? m.codeTab
                : hidden
          }
        >
          {/* Editor Section */}
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              borderRadius: "14px",
              overflow: "hidden",
              border: "1px solid rgba(148,163,184,0.12)",
              background: "#020617",
              ...(isMobile ? m.editorSection : {}),
            }}
          >
            {/* 🔥 HEADER (NEW) */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "8px",
                padding: isMobile ? "8px 10px" : "10px 14px",
                background: "linear-gradient(90deg, #0f172a, #020617)",
                borderBottom: "1px solid rgba(148,163,184,0.1)",
              }}
            >
              {/* LEFT */}
              <div style={{ fontWeight: "700", fontSize: isMobile ? "14px" : "16px" }}>
                🚀 CodeArena
              </div>

              {/* RIGHT */}
              <div style={{ display: "flex", gap: "10px" }}>
                <button
                  onClick={() =>
                    document.dispatchEvent(new Event("toggle-input"))
                  }
                  style={{
                    padding: "6px 12px",
                    borderRadius: "8px",
                    border: "1px solid rgba(148,163,184,0.2)",
                    background: "#1e293b",
                    color: "#e2e8f0",
                    cursor: "pointer",
                    fontWeight: "600",
                  }}
                >
                  Add Input
                </button>

                <button
                  onClick={() => document.dispatchEvent(new Event("run-code"))}
                  style={{
                    padding: "6px 14px",
                    borderRadius: "8px",
                    border: "none",
                    background: "#22c55e",
                    color: "#000",
                    fontWeight: "700",
                    cursor: "pointer",
                  }}
                >
                  ▶ Run Code
                </button>
              </div>
            </div>

            {/* EDITOR */}
            <div style={{ flex: 1, minHeight: 0 }}>
              <CodeEditor
                code={code}
                setCode={setCode}
                roomId={roomId}
                language={language}
                username={username}
              />
            </div>
          </div>

          <div
            ref={consoleRef}
            style={
              isMobile
                ? m.runner
                : {
                    height: "280px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    marginTop: "8px",
                  }
            }
          >
            <CodeRunner code={code} setOutput={setOutput} language={language} />
            <OutputConsole output={output} />
          </div>

          <div
            style={{
              padding: "10px",
              background: "#020617",
              borderTop: "1px solid #1e293b",
              borderRadius: "8px",
              marginTop: "8px",
            }}
          >
            <CodeAnalysisPanel roomId={roomId} />
          </div>
        </div>
      </div>

      {/* Bottom tabs (phones only) */}
      {isMobile && (
        <div style={m.tabBar} role="tablist">
          {[
            { id: "code", icon: "💻", label: "Code" },
            { id: "call", icon: "🎥", label: `Call (${users.length})` },
            { id: "chat", icon: "💬", label: "Chat" },
          ].map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={mobileTab === t.id}
              onClick={() => setMobileTab(t.id)}
              style={m.tab(mobileTab === t.id)}
            >
              <span style={{ fontSize: "18px" }}>{t.icon}</span>
              {t.label}
              {t.id === "chat" && unreadChat > 0 && (
                <span style={m.badge}>{unreadChat > 99 ? "99+" : unreadChat}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const styles = {
  app: {
    height: "100vh",
    display: "flex",
    flexDirection: "column",
    background:
      "radial-gradient(circle at top left, #172554 0%, #0f172a 35%, #020617 100%)",
    color: "#e2e8f0",
    fontFamily: "'Inter', 'Segoe UI', 'Poppins', 'Helvetica Neue', sans-serif",
  },

  topBar: {
    height: "76px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "0 22px",
    borderBottom: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(2, 6, 23, 0.72)",
    backdropFilter: "blur(12px)",
    boxShadow: "0 10px 30px rgba(0,0,0,0.25)",
    zIndex: 10,
  },

  brandWrap: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
  },

  brand: {
    fontSize: "28px",
    fontWeight: 800,
    letterSpacing: "0.4px",
    background: "linear-gradient(90deg, #60a5fa, #22d3ee, #a78bfa)",
    WebkitBackgroundClip: "text",
    WebkitTextFillColor: "transparent",
  },

  roomText: {
    fontSize: "12px",
    color: "#94a3b8",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "520px",
  },

  topBarRight: {
    display: "flex",
    alignItems: "center",
    gap: "14px",
  },

  topControl: {
    background: "rgba(15, 23, 42, 0.82)",
    border: "1px solid rgba(148,163,184,0.14)",
    borderRadius: "14px",
    padding: "10px 14px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
  },

  body: {
    flex: 1,
    display: "flex",
    overflow: "hidden",
    padding: "14px",
    gap: "14px",
  },

  sidebar: {
    width: "340px",
    minWidth: "340px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    background: "rgba(2, 6, 23, 0.62)",
    border: "1px solid rgba(148,163,184,0.12)",
    borderRadius: "22px",
    padding: "14px",
    backdropFilter: "blur(10px)",
    boxShadow: "0 18px 45px rgba(0,0,0,0.28)",
  },

  main: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    overflow: "hidden",
  },

  card: {
    background:
      "linear-gradient(180deg, rgba(15,23,42,0.92), rgba(2,6,23,0.95))",
    border: "1px solid rgba(148,163,184,0.12)",
    borderRadius: "22px",
    boxShadow: "0 18px 45px rgba(0,0,0,0.24)",
  },

  sectionHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "14px 16px",
    borderBottom: "1px solid rgba(148,163,184,0.10)",
  },

  sectionTitle: {
    fontSize: "15px",
    fontWeight: 700,
    color: "#f8fafc",
    letterSpacing: "0.2px",
  },

  sectionSub: {
    fontSize: "12px",
    color: "#94a3b8",
  },

  videoCard: {
    overflow: "hidden",
  },

  participantsCard: {
    padding: "14px",
  },

  participantList: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    marginTop: "10px",
    maxHeight: "150px",
    overflowY: "auto",
  },

  participantItem: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "10px 12px",
    borderRadius: "14px",
    background: "rgba(30, 41, 59, 0.65)",
    border: "1px solid rgba(148,163,184,0.10)",
  },

  avatar: {
    width: "34px",
    height: "34px",
    borderRadius: "50%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "linear-gradient(135deg, #3b82f6, #8b5cf6)",
    color: "#fff",
    fontWeight: 700,
    fontSize: "13px",
    flexShrink: 0,
  },

  participantName: {
    fontSize: "14px",
    fontWeight: 600,
    color: "#e2e8f0",
  },

  participantTag: {
    fontSize: "11px",
    color: "#94a3b8",
  },

  chatCard: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },

  chatMessages: {
    flex: 1,
    overflowY: "auto",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    minHeight: 0,
  },

  emptyState: {
    fontSize: "13px",
    color: "#64748b",
    padding: "14px",
    borderRadius: "14px",
    background: "rgba(15, 23, 42, 0.5)",
    border: "1px dashed rgba(148,163,184,0.16)",
    textAlign: "center",
  },

  messageBubble: {
    padding: "10px 12px",
    borderRadius: "14px",
    background: "rgba(30, 41, 59, 0.72)",
    border: "1px solid rgba(148,163,184,0.10)",
    lineHeight: 1.5,
    wordBreak: "break-word",
  },

  messageUser: {
    fontSize: "12px",
    fontWeight: 700,
    color: "#7dd3fc",
    marginBottom: "4px",
  },

  messageText: {
    fontSize: "13px",
    color: "#e2e8f0",
  },

  chatInputWrap: {
    display: "flex",
    gap: "10px",
    padding: "14px",
    borderTop: "1px solid rgba(148,163,184,0.10)",
  },

  input: {
    flex: 1,
    padding: "12px 14px",
    background: "rgba(15, 23, 42, 0.9)",
    border: "1px solid rgba(148,163,184,0.14)",
    color: "#fff",
    borderRadius: "14px",
    outline: "none",
    fontSize: "14px",
  },

  button: {
    padding: "12px 16px",
    border: "none",
    borderRadius: "14px",
    background: "linear-gradient(135deg, #2563eb, #7c3aed)",
    color: "#fff",
    fontWeight: 700,
    cursor: "pointer",
    boxShadow: "0 10px 24px rgba(59,130,246,0.28)",
  },

  editorCard: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
  },

  editorHeaderBadge: {
    fontSize: "12px",
    fontWeight: 600,
    padding: "6px 10px",
    borderRadius: "999px",
    background: "rgba(34,211,238,0.12)",
    color: "#67e8f9",
    border: "1px solid rgba(34,211,238,0.18)",
  },

  editorWrap: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: "0 0 22px 22px",
  },

  lowerGrid: {
    height: "350px",
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "14px",
  },

  panelBody: {
    padding: "12px",
    height: "calc(100% - 56px)",
    overflow: "hidden",
  },

  analysisCard: {
    minHeight: "180px",
    overflow: "hidden",
  },
};

// Styles used only on phones / small tablets (max-width: 768px)
const m = {
  topBar: {
    ...styles.topBar,
    height: "auto",
    padding: "10px 12px",
    flexWrap: "wrap",
    gap: "8px",
  },

  roomId: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: "100%",
  },

  // Scrollable area between the top bar and the bottom tabs
  content: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    padding: "10px",
  },

  sidebar: {
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    background: "rgba(2, 6, 23, 0.62)",
    border: "1px solid rgba(148,163,184,0.12)",
    borderRadius: "16px",
    padding: "12px",
  },

  callTab: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },

  chatTab: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },

  codeTab: {
    display: "flex",
    flexDirection: "column",
  },

  editorSection: {
    flex: "none",
    height: "60vh",
    minHeight: "320px",
  },

  runner: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginTop: "10px",
    scrollMarginTop: "10px",
  },

  tabBar: {
    display: "flex",
    borderTop: "1px solid rgba(148,163,184,0.14)",
    background: "rgba(2, 6, 23, 0.96)",
    paddingBottom: "env(safe-area-inset-bottom)",
  },

  tab: (active) => ({
    flex: 1,
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "2px",
    padding: "8px 4px",
    background: "none",
    border: "none",
    borderTop: `2px solid ${active ? "#38bdf8" : "transparent"}`,
    color: active ? "#38bdf8" : "#94a3b8",
    fontSize: "12px",
    fontWeight: 700,
    cursor: "pointer",
  }),

  badge: {
    position: "absolute",
    top: "4px",
    left: "calc(50% + 8px)",
    minWidth: "18px",
    height: "18px",
    padding: "0 5px",
    borderRadius: "9px",
    background: "#ef4444",
    color: "#fff",
    fontSize: "11px",
    lineHeight: "18px",
    textAlign: "center",
  },
};

export default InterviewRoom;
