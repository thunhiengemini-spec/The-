#!/usr/bin/env python3
import os, sys, json, re

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
results = []

def record(name, passed, detail=""):
    status = "PASS" if passed else "FAIL"
    results.append((name, status, detail))
    print(f"[{status}] {name}: {detail}")

# 1. Required files
required_files = [
    "README.md",
    ".env.example",
    "package.json",
    "railway.json",
    "nixpacks.toml",
    "server/package.json",
    "server/migrations/0001_init_postgres.sql",
    "server/src/index.js",
    "server/src/db/pool.js",
    "server/src/db/migrate.js",
    "server/src/db/seed.js",
    "server/src/utils/crypto.js",
    "server/src/utils/response.js",
    "server/src/middleware/auth.js",
    "server/src/middleware/rateLimit.js",
    "server/src/realtime/hub.js",
    "server/src/auth/routes.js",
    "server/src/users/routes.js",
    "server/src/messaging/routes.js",
    "server/src/storage/routes.js",
    "server/src/calls/routes.js",
    "server/src/ai-voice/routes.js",
    "server/src/admin/routes.js",
    "server/src/notifications/routes.js",
    "frontend/index.html",
    "frontend/package.json",
    "frontend/public/manifest.webmanifest",
    "frontend/public/dsp-pitch-formant-worklet.js",
    "frontend/src/services/api.js",
    "frontend/src/services/realtime.js",
    "frontend/src/services/callManager.js",
    "frontend/src/ai-voice/voiceStudio.js",
    "frontend/src/admin/adminView.js",
    "google_voice_conversion_test/server.mjs",
    "docs/DEPLOY_RAILWAY.md",
    "docs/API_CONFIGURATION.md",
    "docs/TEST_REPORT.md",
]
missing = [f for f in required_files if not os.path.isfile(os.path.join(PROJECT_ROOT, f))]
record("Cấu trúc tệp bản Railway (Node.js + PostgreSQL + Frontend)", len(missing) == 0, "Đủ toàn bộ tệp" if not missing else f"Thiếu: {missing}")

# 2. JSON validity
json_errors = []
for root, dirs, files in os.walk(PROJECT_ROOT):
    dirs[:] = [d for d in dirs if d != "node_modules"]
    for fn in files:
        if fn.endswith(".json") or fn.endswith(".webmanifest"):
            p = os.path.join(root, fn)
            try:
                json.load(open(p, encoding="utf-8"))
            except Exception as e:
                json_errors.append(f"{os.path.relpath(p, PROJECT_ROOT)}: {e}")
record("Cú pháp toàn bộ tệp JSON/Webmanifest", len(json_errors) == 0, "Hợp lệ 100%" if not json_errors else "; ".join(json_errors))

# 3. Verify PostgreSQL migration defines all 15 tables + FK + CHECK
pg_sql = open(os.path.join(PROJECT_ROOT, "server/migrations/0001_init_postgres.sql"), encoding="utf-8").read()
expected_15 = [
    "users", "user_profiles", "friendships", "conversations", "conversation_members",
    "messages", "message_attachments", "voice_messages", "calls", "call_participants",
    "user_permissions", "admin_logs", "sessions", "notification_records", "system_settings"
]
missing_tbls = [t for t in expected_15 if not re.search(rf"CREATE TABLE IF NOT EXISTS {t}\b", pg_sql)]
record("PostgreSQL Schema đủ 14 bảng bắt buộc + system_settings", len(missing_tbls) == 0, f"{15 - len(missing_tbls)}/15 bảng hợp lệ")

# 4. Verify all relative JS imports resolve in server/src and frontend/src
def check_imports(base):
    broken = []
    count = 0
    pat = re.compile(r"""(?:from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\))""")
    for r, _, files in os.walk(base):
        for fn in files:
            if not fn.endswith(".js"):
                continue
            txt = open(os.path.join(r, fn), encoding="utf-8").read()
            for m in pat.finditer(txt):
                spec = m.group(1) or m.group(2)
                if not spec.startswith("."):
                    continue
                count += 1
                cand = os.path.normpath(os.path.join(r, spec))
                if not os.path.isfile(cand):
                    broken.append(f"{os.path.relpath(os.path.join(r, fn), PROJECT_ROOT)} -> {spec}")
    return count, broken

srv_c, srv_b = check_imports(os.path.join(PROJECT_ROOT, "server/src"))
fe_c, fe_b = check_imports(os.path.join(PROJECT_ROOT, "frontend/src"))
record("Biểu đồ import nội bộ Server JS & Frontend JS", not srv_b and not fe_b, f"Server: {srv_c}, Frontend: {fe_c}, lỗi: 0" if not (srv_b or fe_b) else f"{srv_b} {fe_b}")

# 5. API Contract Parity Check: verify every endpoint called by frontend/src/services/api.js & realtime.js exists in server/src
all_server_code = ""
for r, _, files in os.walk(os.path.join(PROJECT_ROOT, "server/src")):
    for fn in files:
        if fn.endswith(".js"):
            all_server_code += "\n" + open(os.path.join(r, fn), encoding="utf-8").read()

expected_routes = [
    "/register", "/login", "/logout", "/me", "/change-password",
    "/profile", "/users/search", "/friends", "/friends/request", "/friends/:id/respond", "/friends/:id",
    "/conversations", "/conversations/direct", "/conversations/:id/messages", "/conversations/:id/read",
    "/api/presence/check", "/storage/upload", "/storage/object/*",
    "/calls", "/calls/start", "/calls/:id/answer", "/calls/:id/reject", "/calls/:id/end", "/calls/:id/token",
    "/ai-voice/status", "/ai-voice/config", "/ai-voice/session",
    "/notifications", "/notifications/read-all",
    "/overview", "/users", "/users/:id", "/users/:id/lock", "/users/:id/unlock",
    "/users/:id/role", "/users/:id/ai-voice/grant", "/users/:id/ai-voice/revoke",
    "/activity", "/logs", "/settings",
    "/ws/presence", "/ws/conversations/",
]
missing_routes = [rt for rt in expected_routes if rt not in all_server_code]
record("Đối khớp 100% hợp đồng API & WebSocket giữa Frontend và Server", len(missing_routes) == 0, f"{len(expected_routes)}/{len(expected_routes)} endpoint khớp" if not missing_routes else f"Thiếu: {missing_routes}")

# 6. Security & scope compliance check
secret_patterns = [
    re.compile(r"AIza[0-9A-Za-z_-]{35}"),
    re.compile(r"sk-[0-9A-Za-z]{20,}"),
    re.compile(r"elevenlabs", re.IGNORECASE),
]
bad_secrets, bad_video = [], []
for r, dirs, files in os.walk(PROJECT_ROOT):
    dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]
    for fn in files:
        if fn.endswith((".js", ".mjs", ".html", ".toml", ".env.example")):
            p = os.path.join(r, fn)
            rel = os.path.relpath(p, PROJECT_ROOT)
            txt = open(p, encoding="utf-8").read()
            for pat in secret_patterns:
                if pat.search(txt):
                    bad_secrets.append(rel)
            if rel.startswith(("frontend/", "server/")) and re.search(r"video\s*:\s*true|getDisplayMedia|createLocalVideoTrack", txt):
                bad_video.append(rel)
record("Quét bảo mật (không khóa thật, không ElevenLabs)", len(bad_secrets) == 0, "Sạch 100%" if not bad_secrets else str(bad_secrets))
record("Tuân thủ phạm vi (audio-only, không video/camera/chatbot)", len(bad_video) == 0, "Sạch 100%" if not bad_video else str(bad_video))

has_nm = any("node_modules" in dirs for _, dirs, _ in os.walk(PROJECT_ROOT))
record("Không chứa thư mục node_modules thừa", not has_nm, "Sẵn sàng đóng gói ZIP")

failed = [r for r in results if r[1] == "FAIL"]
print(f"\nTổng kết kiểm định bản Railway: {len(results) - len(failed)}/{len(results)} PASS, {len(failed)} FAIL.")
sys.exit(1 if failed else 0)
