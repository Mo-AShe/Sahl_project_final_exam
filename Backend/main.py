import os

import psycopg2
from flask import Flask, jsonify, send_from_directory
from flask_cors import CORS

from config import DATABASE_URL
from routes.auth_routes import auth_bp
from routes.escrow_routes import escrow_bp
from routes.orders_routes import orders_bp
from routes.favorites_routes import favorites_bp
from routes.listings_routes import listings_bp
from routes.recommendations_routes import recommendations_bp
from routes.stations_routes import stations_bp
from routes.category_routes import category_bp
from routes.subscription_routes import subscription_bp
from routes.admin_routes import admin_bp
from utils import error

if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set. Copy .env.example to .env and fill it in.")

app = Flask(__name__)
CORS(app)

FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "Frontend"))

for blueprint in (
    auth_bp,
    listings_bp,
    stations_bp,
    escrow_bp,
    orders_bp,
    recommendations_bp,
    favorites_bp,
    category_bp,
    subscription_bp,
    admin_bp,
):
    app.register_blueprint(blueprint)


@app.route("/api/health", methods=["GET"])
def health_check():
    route_paths = {str(rule) for rule in app.url_map.iter_rules()}
    return jsonify({
        "status": "healthy",
        "service": "Sahl Backend API",
        "subscription_route": "/api/subscription" in route_paths,
    })


@app.route("/", methods=["GET"])
def frontend_index():
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.route("/admin/login", methods=["GET"])
def admin_login_page():
    return send_from_directory(FRONTEND_DIR, "admin/login.html")


@app.route("/admin/dashboard", methods=["GET"])
def admin_dashboard_page():
    return send_from_directory(FRONTEND_DIR, "admin/dashboard.html")


@app.route("/admin/users", methods=["GET"])
@app.route("/admin/products", methods=["GET"])
@app.route("/admin/orders", methods=["GET"])
@app.route("/admin/subscriptions", methods=["GET"])
@app.route("/admin/transactions", methods=["GET"])
@app.route("/admin/categories", methods=["GET"])
@app.route("/admin/reports", methods=["GET"])
def admin_section_page():
    return send_from_directory(FRONTEND_DIR, "admin/dashboard.html")


@app.route("/<path:filename>", methods=["GET"])
def frontend_assets(filename):
    return send_from_directory(FRONTEND_DIR, filename)


@app.errorhandler(psycopg2.Error)
def handle_database_error(exc):
    app.logger.exception("Database error")
    return error("Database error. Please try again.", 500)


if __name__ == "__main__":
    # Debug mode (and its interactive debugger) is opt-in and bound to localhost.
    # Run with:  FLASK_DEBUG=1 python main.py
    # To expose the server on your network deliberately:  SAHL_HOST=0.0.0.0 python main.py
    debug = os.environ.get("FLASK_DEBUG") == "1"
    host = os.environ.get("SAHL_HOST", "127.0.0.1")
    port = int(os.environ.get("SAHL_PORT", "5000"))
    app.run(host=host, port=port, debug=debug)