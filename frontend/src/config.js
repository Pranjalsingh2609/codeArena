// frontend/src/config.js
// Backend address. Set REACT_APP_BACKEND_URL:
//  - on Netlify: Site configuration > Environment variables (then redeploy)
//  - for local development: in frontend/.env, e.g. REACT_APP_BACKEND_URL=http://localhost:5000
export const BACKEND_URL = (
  process.env.REACT_APP_BACKEND_URL || "http://localhost:5000"
).replace(/\/+$/, "");

export const API_URL = `${BACKEND_URL}/api`;
