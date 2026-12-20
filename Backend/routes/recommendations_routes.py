"""Recommendation endpoints. The algorithm lives in recommender.py."""
from flask import Blueprint, jsonify, request

import recommender
from database import execute
from routes.auth_routes import request_actor
from utils import error, get_json_dict

recommendations_bp = Blueprint("recommendations", __name__)

# Interaction strength: view = 1, favorite = 2, purchase = 3 (a click counts as a view).
INTERACTION_WEIGHTS = {
    "view": recommender.VIEW_WEIGHT,
    "click": recommender.VIEW_WEIGHT,
    "buy_intent": recommender.VIEW_WEIGHT,
    "favorite": recommender.FAVORITE_WEIGHT,
    "purchase": recommender.PURCHASE_WEIGHT,
}


def _store_interaction(data, type_key, listing_key):
    """Validate the request and store one interaction (see recommender.record_interaction).
    Returns ((visitor, listing_id, kind), None) on success or (None, error_response)."""
    visitor, _ = request_actor(data.get("visitor_id"))
    if not visitor:
        return None, error("Invalid visitor_id")
    kind = str(data.get(type_key) or "view").lower()
    if kind not in INTERACTION_WEIGHTS:
        return None, error("Unknown interaction type")
    try:
        listing_id = int(data.get(listing_key))
    except (TypeError, ValueError):
        return None, error("listing_id must be an integer")
    # Repeating an interaction is harmless: weights only change for a new or stronger one.
    if recommender.record_interaction(visitor, listing_id, INTERACTION_WEIGHTS[kind]) is None:
        return None, error("Listing not found", 404)
    return (visitor, listing_id, kind), None


@recommendations_bp.route("/api/events/view", methods=["POST"])
@recommendations_bp.route("/api/events/interaction", methods=["POST"])
def record_view():
    """Body: {"visitor_id": "...", "listing_id": 5, "type": "view|click|buy_intent|favorite|purchase"}"""
    _, problem = _store_interaction(get_json_dict(), "type", "listing_id")
    return problem or jsonify({"success": True})


@recommendations_bp.route("/api/recommendations/event", methods=["POST"])
def record_recommendation_event():
    """Called when someone opens a recommended product.
    Body: {"recommended_listing_id": 5, "source_listing_id": null, "event_type": "view"}
    The click is stored as an interaction (the history used by CB/CF) AND logged once in
    recommendation_events, a separate log for measuring how recommendations perform."""
    data = get_json_dict()
    saved, problem = _store_interaction(data, "event_type", "recommended_listing_id")
    if problem:
        return problem
    visitor, listing_id, kind = saved
    try:
        source_id = int(data.get("source_listing_id"))
    except (TypeError, ValueError):
        source_id = None
    execute(
        """INSERT INTO recommendation_events (visitor_id, recommended_listing_id, source_listing_id, event_type, success_weight)
           VALUES (%s, %s, (SELECT id FROM listings WHERE id = %s), %s, %s)""",
        (visitor, listing_id, source_id, kind, INTERACTION_WEIGHTS[kind]),
    )
    return jsonify({"success": True})


@recommendations_bp.route("/api/listings/<int:listing_id>/similar", methods=["GET"])
def similar_listings(listing_id):
    """Similar ads, based on collaborative filtering around the product the shopper is viewing.
    Optional ?visitor_id=...; without it the visitor is treated as anonymous."""
    visitor, _ = request_actor(request.args.get("visitor_id"))
    items = recommender.similar_listings(listing_id, visitor or None)
    if items is None:
        return error("Listing not found", 404)
    method = "collaborative" if any(i["via"] == "collaborative" for i in items) else "content-based"
    return jsonify({"success": True, "listings": items, "method": method})


@recommendations_bp.route("/api/recommendations", methods=["GET"])
def recommendations():
    """Recommended For You: hybrid, CB only, CF only, or popular/recent depending on the data."""
    visitor, _ = request_actor(request.args.get("visitor_id"))
    if not visitor:
        return error("Invalid visitor_id")
    details = recommender.recommendation_details(visitor)
    # mode: hybrid | content-based | collaborative | cold-start (popular/recent, NOT personalised)
    return jsonify({"success": True, "listings": details["items"], "based_on": details["based_on"],
                    "mode": details["mode"], "personalized": details["mode"] != "cold-start"})
