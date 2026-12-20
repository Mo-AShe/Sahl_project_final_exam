"""Parcel tracking by barcode (placing and moving orders lives in orders_routes.py)."""
from flask import Blueprint, jsonify

from database import fetch_all, fetch_one
from utils import error

escrow_bp = Blueprint("escrow", __name__)


@escrow_bp.route("/api/track/<code>", methods=["GET"])
def track(code):
    p = fetch_one(
        """SELECT barcode, item, status, origin, destination,
                  estimated_delivery AS "estimatedDelivery"
           FROM parcels WHERE barcode = %s""",
        (code.strip().upper(),),
    )
    if not p:
        return error("Tracking code not found", 404)
    history = fetch_all(
        "SELECT event_time AS time, step FROM parcel_history WHERE barcode = %s ORDER BY position",
        (p["barcode"],),
    )
    p["history"] = history
    return jsonify({"success": True, "parcel": p})
