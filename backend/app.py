"""
ASD Adaptive Learning System — Flask Application
==================================================
Lean entry point: defines routes and starts the server.
All ML logic lives in emotion_engine.py.
All camera/pipeline logic lives in camera.py.
"""

from flask import Flask, render_template, jsonify, session, redirect, url_for
import threading
import os
from flask_sqlalchemy import SQLAlchemy
from flask_bcrypt import Bcrypt

# Import emotion and content mappings for full state reset
from config import EMOTION_EMOJI, CONTENT_MAP

# ── Config — single source of truth for all constants ─────────────────────────
from config import SECRET_KEY

# ── Camera / ML pipeline (imported from new modules) ─────────────────────────
from camera import (
    get_lock, get_state,
    start_camera_pipeline, session_timer,
)

# ── App ───────────────────────────────────────────────────────────────────────
app = Flask(__name__, template_folder="../templates", static_folder="../static")

# ── Auth / DB config ──────────────────────────────────────────────────────────
app.config["SECRET_KEY"]                  = SECRET_KEY
app.config["SQLALCHEMY_DATABASE_URI"]     = "sqlite:///" + os.path.join(
    os.path.abspath(os.path.dirname(__file__)), "..", "users.db"
)
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

db     = SQLAlchemy(app)
bcrypt = Bcrypt(app)

from auth import init_auth, login_required
User = init_auth(app, db, bcrypt)

# Grab references to shared lock and state from camera module
_lock = get_lock()
state = get_state()


# ── Flask routes ───────────────────────────────────────────────────────────────

@app.route("/")
@app.route("/dashboard")
@login_required
def index():
    username = session.get("username", "User")
    return render_template("index.html", username=username)


@app.route("/start_camera")
@login_required
def start_camera():
    with _lock:
        if state["camera_running"]:
            return jsonify({"status": "already running"})
        state.update({
            "camera_running": True,
            "session_seconds": 0,
            "engaged_frames": 0,
            "total_frames": 0,
            "alerts": 0,
            "history": [],
            "fps": 0.0,
            # Reset dynamic metrics
            "face_detected": False,
            "emotion": "Neutral",
            "emoji": EMOTION_EMOJI.get("Neutral", "😐"),
            "confidence": 0.0,
            "attention": 0,
            "engagement": "disengaged",
            "content": CONTENT_MAP["Neutral"],
            "frame_b64": None,
        })
    threading.Thread(target=start_camera_pipeline, daemon=True).start()
    threading.Thread(target=session_timer, daemon=True).start()
    return jsonify({"status": "camera started"})


@app.route("/stop_camera")
@login_required
def stop_camera():
    with _lock:
        state["camera_running"] = False
    return jsonify({"status": "camera stopped"})


@app.route("/get_state")
@login_required
def get_state_route():
    with _lock:
        total   = state["total_frames"]
        engaged = state["engaged_frames"]
        eng_pct = round(engaged / total * 100) if total > 0 else 0
        secs    = state["session_seconds"]
        return jsonify({
            "camera_running":  state["camera_running"],
            "face_detected":   state["face_detected"],
            "emotion":         state["emotion"],
            "emoji":           state["emoji"],
            "confidence":      round(state["confidence"]),
            "attention":       state["attention"],
            "engagement":      state["engagement"],
            "content":         state["content"],
            "session_time":    f"{secs//60:02d}:{secs%60:02d}",
            "session_seconds": secs,
            "engaged_pct":     eng_pct,
            "total_frames":    total,
            "alerts":          state["alerts"],
            "fps":             state["fps"],
            "history":         state["history"][-20:],
            "frame_b64":       state["frame_b64"],
        })


@app.route("/get_frame")
@login_required
def get_frame():
    with _lock:
        return jsonify({"frame": state["frame_b64"]})

if __name__ == "__main__":
    # Create auth tables on first run
    with app.app_context():
        db.create_all()
        print("[INFO] Auth database ready (users.db)")

    print("=" * 55)
    print("  ASD Adaptive Learning System — Optimized Backend")
    print("  Open http://127.0.0.1:5000 in your browser")
    print("=" * 55)
    app.run(debug=False, use_reloader=False, port=5000, threaded=True)
