"""Orders: place an order (simulated payment), see my orders, and move an order along."""
import hashlib

from flask import Blueprint, jsonify, request

import order_flow
import recommender
from routes.auth_routes import current_user
from utils import error, get_json_dict

orders_bp = Blueprint("orders", __name__)


def _fail(e):
    return error(e.message, e.status)


@orders_bp.route("/api/orders", methods=["GET"])
def my_orders():
    user = current_user()
    if not user:
        return error("Please sign in first.", 401)
    return jsonify({"success": True, **order_flow.list_orders(user["email"])})


@orders_bp.route("/api/orders/quote", methods=["GET"])
def order_quote():
    try:
        listing_id = int(request.args.get("listing_id"))
    except (TypeError, ValueError):
        return error("listing_id is required")
    try:
        return jsonify({"success": True, "quote": order_flow.get_quote(listing_id, str(request.args.get("station_id") or ""))})
    except order_flow.OrderError as e:
        return _fail(e)


@orders_bp.route("/api/orders", methods=["POST"])
def create_order():
    buyer = current_user()
    if not buyer:
        return error("Please sign in first.", 401)
    data = get_json_dict()
    try:
        listing_id = int(data.get("listing_id"))
    except (TypeError, ValueError):
        return error("listing_id is required")
    try:
        order = order_flow.create_order(
            buyer, listing_id,
            str(data.get("payment_method") or "").strip(),
            str(data.get("station_id") or "").strip(),
        )
    except order_flow.OrderError as e:
        return _fail(e)
    try:  # a purchase is the strongest signal for the recommender (best effort, never blocks the order)
        visitor = "u_" + hashlib.sha256(buyer["email"].encode()).hexdigest()[:32]
        recommender.record_interaction(visitor, listing_id, recommender.PURCHASE_WEIGHT)
    except Exception:
        pass
    return jsonify({"success": True, "order": order}), 201


@orders_bp.route("/api/orders/<int:order_id>/<action>", methods=["POST"])
def order_action(order_id, action):
    user = current_user()
    if not user:
        return error("Please sign in first.", 401)
    try:
        status = order_flow.act(order_id, action, user["email"])
    except order_flow.OrderError as e:
        return _fail(e)
    return jsonify({"success": True, "status": status})
