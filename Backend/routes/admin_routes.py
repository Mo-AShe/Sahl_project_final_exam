"""Separate administrator authentication and dashboard API."""
import hashlib
import secrets
from urllib.parse import unquote

from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash

from database import execute, fetch_all, fetch_one
from utils import error, get_json_dict
import order_flow
import recommender

admin_bp = Blueprint("admin", __name__)


def current_admin():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    return fetch_one(
        """SELECT a.username, a.role
           FROM admin_sessions s
           JOIN admin_users a ON a.username = s.username
           WHERE s.token = %s AND a.role = 'admin'""",
        (header[7:].strip(),),
    )


@admin_bp.route("/api/admin/login", methods=["POST"])
def admin_login():
    data = get_json_dict()
    username = str(data.get("username") or "").strip()
    password = str(data.get("password") or "")
    admin = fetch_one(
        "SELECT username, password_hash, role FROM admin_users WHERE lower(username) = lower(%s)",
        (username,),
    )
    if not admin or admin["role"] != "admin" or not check_password_hash(admin["password_hash"], password):
        return error("Invalid admin username or password.", 401)
    token = secrets.token_urlsafe(32)
    execute(
        "INSERT INTO admin_sessions (token, username) VALUES (%s,%s)",
        (token, admin["username"]),
    )
    return jsonify({
        "success": True,
        "token": token,
        "admin": {"username": username, "role": "admin"},
    })


@admin_bp.route("/api/admin/me", methods=["GET"])
def admin_me():
    admin = current_admin()
    if not admin:
        return error("Administrator access required.", 401)
    return jsonify({"success": True, "admin": admin})


@admin_bp.route("/api/admin/logout", methods=["POST"])
def admin_logout():
    header = request.headers.get("Authorization", "")
    if header.startswith("Bearer "):
        execute(
            "DELETE FROM admin_sessions WHERE token = %s",
            (header[7:].strip(),),
        )
    return jsonify({"success": True})


@admin_bp.route("/api/admin/dashboard", methods=["GET"])
def admin_dashboard():
    admin = current_admin()
    if not admin:
        return error("Administrator access required.", 401)
    users = fetch_one("SELECT COUNT(*) AS count FROM users")["count"]
    listings = fetch_one("SELECT COUNT(*) AS count FROM listings")["count"]
    subscriptions = fetch_one("SELECT COUNT(*) AS count FROM seller_subscriptions")["count"]
    categories = fetch_one("SELECT COUNT(*) AS count FROM categories")["count"]
    sellers = fetch_one("SELECT COUNT(*) AS count FROM users WHERE role='seller'")["count"]
    buyers = fetch_one("SELECT COUNT(*) AS count FROM users WHERE role='buyer'")["count"]
    active_listings = fetch_one("SELECT COUNT(*) AS count FROM listings WHERE status='Active'")["count"]
    order_count = fetch_one("SELECT COUNT(*) AS count FROM orders")["count"]
    pending_orders = fetch_one("SELECT COUNT(*) AS count FROM orders WHERE order_status='Pending'")["count"]
    revenue = fetch_one(
        """SELECT COALESCE(SUM(amount),0) AS total FROM transactions
           WHERE transaction_type='Subscription' AND payment_status='Successful' AND is_simulated=TRUE"""
    )["total"]
    recent_users = fetch_all(
        "SELECT name,email,role,to_char(created_at,'YYYY-MM-DD HH24:MI') AS date FROM users ORDER BY created_at DESC LIMIT 5"
    )
    recent_products = fetch_all(
        "SELECT id,title,seller,to_char(date,'YYYY-MM-DD') AS date,status FROM listings ORDER BY id DESC LIMIT 5"
    )
    recent_orders = fetch_all(
        """SELECT id,product_name,buyer_email,seller_email,total_price,order_status,
                  to_char(created_at,'YYYY-MM-DD HH24:MI') AS date FROM orders ORDER BY created_at DESC LIMIT 5"""
    )
    recent_subscriptions = fetch_all(
        """SELECT user_email,plan_name,to_char(updated_at,'YYYY-MM-DD HH24:MI') AS date
           FROM seller_subscriptions ORDER BY updated_at DESC LIMIT 5"""
    )
    return jsonify({
        "success": True,
        "admin": admin,
        "stats": {
            "users": users,
            "products": listings,
            "subscriptions": subscriptions,
            "categories": categories,
            "sellers": sellers,
            "buyers": buyers,
            "active_listings": active_listings,
            "orders": order_count,
            "pending_orders": pending_orders,
            "subscription_revenue": float(revenue),
        },
        "recent_activity": {
            "users": recent_users,
            "products": recent_products,
            "orders": recent_orders,
            "subscriptions": recent_subscriptions,
        },
    })


def require_admin():
    return current_admin()


@admin_bp.route("/api/admin/users", methods=["GET"])
def admin_users():
    if not require_admin():
        return error("Administrator access required.", 401)
    search = str(request.args.get("search") or "").strip().lower()
    role = str(request.args.get("role") or "All")
    status = str(request.args.get("status") or "All")
    rows = fetch_all(
        """SELECT email,name,role,is_active,
                  to_char(created_at,'YYYY-MM-DD') AS registration_date
           FROM users ORDER BY created_at DESC"""
    )
    filtered = []
    for row in rows:
        if search and search not in (row["name"] + " " + row["email"]).lower():
            continue
        if role != "All" and row["role"] != role.lower():
            continue
        if status != "All":
            desired = status.lower() == "active"
            if bool(row["is_active"]) != desired:
                continue
        filtered.append(row)
    return jsonify({"success": True, "users": filtered})


@admin_bp.route("/api/admin/users/<path:email>", methods=["PUT"])
def update_admin_user(email):
    if not require_admin():
        return error("Administrator access required.", 401)
    email = unquote(str(email).strip())
    data = get_json_dict()
    if str(email).lower() == "adminmail@gmail.com":
        return error("Cannot deactivate or change the primary administrator.", 403)
    is_active = data.get("is_active")
    role = str(data.get("role") or "").strip().lower()
    if is_active is not None:
        execute("UPDATE users SET is_active=%s WHERE lower(email)=lower(%s)", (bool(is_active), email))
    if role in {"buyer", "seller", "admin"}:
        if role == "admin":
            return error("Use the admin account setup to assign administrator access.", 403)
        execute("UPDATE users SET role=%s WHERE lower(email)=lower(%s)", (role, email))
    return jsonify({"success": True})


@admin_bp.route("/api/admin/users/<path:email>/details", methods=["GET"])
def admin_user_details(email):
    if not require_admin():
        return error("Administrator access required.", 401)
    email = unquote(str(email).strip())
    user = fetch_one(
        """SELECT email,name,phone,governorate,role,is_active,
                  to_char(created_at,'YYYY-MM-DD') AS registration_date
           FROM users WHERE lower(email)=lower(%s)""",
        (email,),
    )
    if not user:
        return jsonify({
            "success": True,
            "user": {
                "email": email,
                "name": "Deleted or unavailable",
                "phone": "",
                "governorate": "",
                "role": "unknown",
                "is_active": False,
                "registration_date": "",
            },
            "products": [],
            "orders": [],
        })
    products = fetch_all(
        "SELECT id,title,category,price,status,to_char(date,'YYYY-MM-DD') AS date FROM listings WHERE lower(seller_email)=lower(%s)",
        (email,),
    )
    orders = fetch_all(
        """SELECT id,product_name,total_price,order_status,payment_status,
                  to_char(created_at,'YYYY-MM-DD') AS date
           FROM orders WHERE lower(buyer_email)=lower(%s) OR lower(seller_email)=lower(%s)
           ORDER BY created_at DESC""",
        (email, email),
    )
    return jsonify({"success": True, "user": user, "products": products, "orders": orders})


@admin_bp.route("/api/admin/users/<path:email>/recommendations", methods=["GET"])
def admin_user_recommendations(email):
    if not require_admin():
        return error("Administrator access required.", 401)
    email = unquote(str(email).strip())
    user = fetch_one(
        """SELECT email,name,role, is_active,
                  to_char(created_at,'YYYY-MM-DD') AS registration_date
           FROM users WHERE lower(email)=lower(%s)""",
        (email,),
    )
    if not user:
        empty_profile = {
            "user_id": email,
            "total_viewed": 0,
            "total_favorites": 0,
            "total_purchased": 0,
            "categories": [],
            "subcategories": [],
            "brands": [],
            "keywords": [],
            "contributing_products": [],
        }
        return jsonify({
            "success": True,
            "profile": empty_profile,
            "content": {
                "weights": {"View": 1, "Favorite": 2, "Purchase": 3},
                "explanation": "This user record is no longer available.",
            },
            "collaborative": {
                "available": False,
                "similar_user_count": 0,
                "message": "This user record is no longer available.",
            },
            "hybrid": {
                "content_weight": 50,
                "collaborative_weight": 50,
                "mode": "cold-start",
                "cold_start": True,
            },
            "recommendations": [],
            "history": [],
        })

    visitor_id = "u_" + hashlib.sha256(user["email"].encode()).hexdigest()[:32]

    viewed = fetch_all(
        """SELECT lv.listing_id, l.title, l.category, l.subcategory, l.attributes, l.keywords,
                  to_char(lv.created_at,'YYYY-MM-DD HH24:MI') AS date, lv.weight
           FROM listing_views lv
           JOIN listings l ON l.id=lv.listing_id
           WHERE lv.visitor_id=%s
           ORDER BY lv.created_at DESC""",
        (visitor_id,),
    )
    favorited = fetch_all(
        """SELECT f.listing_id, l.title, l.category, l.subcategory, l.attributes, l.keywords,
                  to_char(f.created_at,'YYYY-MM-DD HH24:MI') AS date
           FROM favorites f
           JOIN listings l ON l.id=f.listing_id
           WHERE f.visitor_id=%s
           ORDER BY f.created_at DESC""",
        (visitor_id,),
    )
    purchased = fetch_all(
        """SELECT o.listing_id,l.title,l.category,l.subcategory,l.attributes,l.keywords,
                  to_char(o.created_at,'YYYY-MM-DD HH24:MI') AS date
           FROM orders o
           JOIN listings l ON l.id=o.listing_id
           WHERE lower(o.buyer_email)=lower(%s)
           ORDER BY o.created_at DESC""",
        (email,),
    )

    activity = {}
    for row in viewed:
        item = activity.setdefault(row["listing_id"], {"viewed": 0, "favorited": 0, "purchased": 0, "row": row})
        item["viewed"] = 1
    for row in favorited:
        item = activity.setdefault(row["listing_id"], {"viewed": 0, "favorited": 0, "purchased": 0, "row": row})
        item["favorited"] = 1
    for row in purchased:
        item = activity.setdefault(row["listing_id"], {"viewed": 0, "favorited": 0, "purchased": 0, "row": row})
        item["purchased"] = 1

    categories = {}
    subcategories = {}
    brands = {}
    keywords = {}
    contributing = []
    for listing_id, flags in activity.items():
        row = flags["row"]
        weight = flags["viewed"] * 1 + flags["favorited"] * 2 + flags["purchased"] * 3
        category = str(row["category"] or "").strip()
        subcategory = str(row["subcategory"] or "").strip()
        if category:
            categories[category] = categories.get(category, 0) + weight
        if subcategory:
            subcategories[subcategory] = subcategories.get(subcategory, 0) + weight
        attributes = dict(row["attributes"] or {})
        brand = attributes.get("Brand") or attributes.get("brand")
        if brand:
            brand = str(brand).strip()
            brands[brand] = brands.get(brand, 0) + weight
        for keyword in str(row["keywords"] or "").split(","):
            keyword = keyword.strip()
            if keyword:
                keywords[keyword] = keywords.get(keyword, 0) + weight
        contributing.append({
            "listing_id": listing_id,
            "title": row["title"],
            "category": category,
            "subcategory": subcategory,
            "weight": weight,
        })

    def ranked(mapping):
        return [{"name": name, "weight": weight} for name, weight in sorted(mapping.items(), key=lambda x: (-x[1], x[0]))[:10]]

    # Everything below comes straight from the recommender, so the admin sees what the user sees.
    # create_weights=False: only looking at a user must not create or change anything.
    details = recommender.recommendation_details(visitor_id, limit=10, create_weights=False)
    mode = details["mode"]
    # Popular/recent fallback products are NOT personalised, so a cold-start user shows no list here.
    personalized_items = [] if mode == "cold-start" else details["items"]
    content_weight, collaborative_weight = recommender.get_user_weights(visitor_id)  # saved for this user
    method_names = {"hybrid": "Hybrid", "content-based": "Content-Based",
                    "collaborative": "Collaborative", "cold-start": "Popular / Recent"}
    recommendation_rows = []
    for item in personalized_items:
        scores = item.get("scores", {})
        recommendation_rows.append({
            "id": item["id"],
            "title": item["title"],
            "category": item["category"],
            "image": item["image"],
            "content_score": scores.get("content"),            # None = that method was not available
            "collaborative_score": scores.get("collaborative"),
            "hybrid_score": scores.get("hybrid"),
            "method": method_names[mode],
        })

    history = []
    for row in viewed:
        history.append({"listing_id": row["listing_id"], "title": row["title"], "type": "View", "date": row["date"], "weight": 1})
    for row in favorited:
        history.append({"listing_id": row["listing_id"], "title": row["title"], "type": "Favorite", "date": row["date"], "weight": 2})
    for row in purchased:
        history.append({"listing_id": row["listing_id"], "title": row["title"], "type": "Purchase", "date": row["date"], "weight": 3})
    history.sort(key=lambda row: row["date"], reverse=True)

    return jsonify({
        "success": True,
        "parameters": {
            "view_weight": recommender.VIEW_WEIGHT,
            "favorite_weight": recommender.FAVORITE_WEIGHT,
            "purchase_weight": recommender.PURCHASE_WEIGHT,
            "content_category_weight": recommender.W_CATEGORY,
            "content_brand_weight": recommender.W_BRAND,
            "content_keyword_weight": recommender.W_KEYWORDS,
            "mode": method_names[mode],
            "interacted_products": len(details["history"]),
        },
        "profile": {
            "user_id": user["email"],
            "total_viewed": len(viewed),
            "total_favorites": len(favorited),
            "total_purchased": len(purchased),
            "categories": ranked(categories),
            "subcategories": ranked(subcategories),
            "brands": ranked(brands),
            "keywords": ranked(keywords),
            "contributing_products": sorted(contributing, key=lambda row: (-row["weight"], row["title"]))[:10],
        },
        "content": {
            "weights": {"View": 1, "Favorite": 2, "Purchase": 3},
            "explanation": "Views add 1, favorites add 2, and purchases add 3 to category, brand, and keyword preferences.",
        },
        "collaborative": {
            "available": details["cf_ok"],
            "similar_user_count": details["similar_users"],
            "shared_interaction_product_count": len(details["history"]),
            "message": ("Similar-user collaborative recommendations are available."
                        if details["cf_ok"] else "Not enough interaction data for collaborative recommendations."),
        },
        "hybrid": {
            "content_weight": content_weight,
            "collaborative_weight": collaborative_weight,
            "mode": mode,
            "cold_start": mode == "cold-start",
            "explanation": (
                f"This user's saved weights are {content_weight}% content-based and "
                f"{collaborative_weight}% collaborative. Current method: {method_names[mode]}. "
                "Each new view, favorite or purchase moves the weights by 1, 2 or 3 points "
                "towards the method that scored higher."
            ),
            "method_explanation": {
                "cold_start": "No usable history: popular and recent products are shown.",
                "content": "Only content similarity is available (CB 100%).",
                "collaborative": "Only similar-user data is available (CF 100%).",
                "hybrid": "Content and collaborative scores are mixed with this user's saved weights.",
            },
        },
        "recommendations": recommendation_rows,
        "history": history[:30],
    })


@admin_bp.route("/api/admin/products", methods=["GET"])
def admin_products():
    if not require_admin():
        return error("Administrator access required.", 401)
    search = str(request.args.get("search") or "").strip().lower()
    category = str(request.args.get("category") or "All")
    status = str(request.args.get("status") or "All")
    rows = fetch_all(
        """SELECT id,title,seller,seller_email,category,subcategory,price,condition,status,
                  COALESCE(rejection_reason,'') AS rejection_reason,image,
                  to_char(date,'YYYY-MM-DD') AS publication_date
           FROM listings ORDER BY id DESC"""
    )
    filtered = [
        row for row in rows
        if (not search or search in (row["title"] + " " + row["seller"]).lower())
        and (category == "All" or row["category"] == category)
        and (status == "All" or row["status"] == status)
    ]
    return jsonify({"success": True, "products": filtered})


@admin_bp.route("/api/admin/products/<int:listing_id>", methods=["PUT"])
def update_admin_product(listing_id):
    if not require_admin():
        return error("Administrator access required.", 401)
    data = get_json_dict()
    status = str(data.get("status") or "").strip()
    reason = str(data.get("reason") or "").strip()
    if status not in {"Active", "Pending", "Rejected", "Inactive", "Removed", "Sold"}:
        return error("Invalid product status.")
    execute(
        "UPDATE listings SET status=%s,rejection_reason=%s WHERE id=%s",
        (status, reason if status in {"Rejected", "Removed"} else "", listing_id),
    )
    return jsonify({"success": True})


@admin_bp.route("/api/admin/orders", methods=["GET"])
def admin_orders():
    if not require_admin():
        return error("Administrator access required.", 401)
    search = str(request.args.get("search") or "").strip().lower()
    status = str(request.args.get("status") or "All")
    rows = fetch_all(
        """SELECT o.id,o.buyer_email,o.seller_email,o.product_name,o.total_price,
                  o.payment_method,o.payment_status,o.order_status,o.pickup_station,o.escrow_status,o.tracking_code,
                  to_char(o.created_at,'YYYY-MM-DD HH24:MI') AS date,
                  ub.name AS buyer_name, us.name AS seller_name
           FROM orders o
           JOIN users ub ON ub.email=o.buyer_email
           LEFT JOIN users us ON us.email=o.seller_email
           ORDER BY o.created_at DESC"""
    )
    filtered = [
        row for row in rows
        if (not search or search in (str(row["id"]) + " " + row["buyer_name"] + " " + row["product_name"]).lower())
        and (status == "All" or row["order_status"] == status)
    ]
    return jsonify({"success": True, "orders": filtered})


@admin_bp.route("/api/admin/orders/<int:order_id>", methods=["GET", "PUT"])
def admin_order(order_id):
    if not require_admin():
        return error("Administrator access required.", 401)
    if request.method == "PUT":
        data = get_json_dict()
        order_status = str(data.get("order_status") or "").strip()
        payment_status = str(data.get("payment_status") or "").strip()
        if order_status:
            try:
                order_flow.admin_set_status(order_id, order_status)
            except order_flow.OrderError as e:
                return error(e.message, e.status)
        if payment_status:
            if payment_status not in {"Pending","Successful","Failed","Collected"}:
                return error("Invalid payment status.")
            execute("UPDATE orders SET payment_status=%s WHERE id=%s", (payment_status, order_id))
        return jsonify({"success": True})
    row = fetch_one(
        """SELECT o.*, ub.name AS buyer_name, ub.phone AS buyer_phone,
                  ub.governorate AS buyer_governorate,
                  us.name AS seller_name
           FROM orders o
           JOIN users ub ON ub.email=o.buyer_email
           LEFT JOIN users us ON us.email=o.seller_email
           WHERE o.id=%s""",
        (order_id,),
    )
    if not row:
        return error("Order not found", 404)
    return jsonify({"success": True, "order": row})


@admin_bp.route("/api/admin/subscriptions", methods=["GET"])
def admin_subscriptions():
    if not require_admin():
        return error("Administrator access required.", 401)
    plans = fetch_all(
        """SELECT p.name,p.price,p.duration_days,p.is_active,
                  COUNT(s.user_email) AS subscriber_count
           FROM subscription_plans p
           LEFT JOIN seller_subscriptions s ON s.plan_name=p.name
           GROUP BY p.name,p.price,p.duration_days,p.is_active
           ORDER BY p.price"""
    )
    subscribers = fetch_all(
        """SELECT s.user_email,u.name,s.plan_name,
                  to_char(s.started_at,'YYYY-MM-DD') AS started_at,
                  to_char(s.expires_at,'YYYY-MM-DD') AS expires_at
           FROM seller_subscriptions s
           LEFT JOIN users u ON u.email=s.user_email
           ORDER BY s.updated_at DESC"""
    )
    history = fetch_all(
        """SELECT id,user_email,payment_method,amount,payment_status,
                  to_char(created_at,'YYYY-MM-DD HH24:MI') AS date
           FROM transactions WHERE transaction_type='Subscription'
           ORDER BY created_at DESC"""
    )
    return jsonify({"success": True, "plans": plans, "subscribers": subscribers, "history": history})


@admin_bp.route("/api/admin/subscriptions/<plan_name>", methods=["PUT"])
def update_subscription_plan(plan_name):
    if not require_admin():
        return error("Administrator access required.", 401)
    data = get_json_dict()
    price = data.get("price")
    duration = data.get("duration_days")
    is_active = data.get("is_active")
    if price is not None:
        try:
            price = float(price)
            if price < 0:
                raise ValueError
        except (TypeError, ValueError):
            return error("Invalid plan price.")
        execute("UPDATE subscription_plans SET price=%s WHERE name=%s", (price, plan_name))
    if duration is not None:
        try:
            duration = int(duration)
            if duration <= 0:
                raise ValueError
        except (TypeError, ValueError):
            return error("Invalid plan duration.")
        execute("UPDATE subscription_plans SET duration_days=%s WHERE name=%s", (duration, plan_name))
    if is_active is not None:
        execute("UPDATE subscription_plans SET is_active=%s WHERE name=%s", (bool(is_active), plan_name))
    return jsonify({"success": True})


@admin_bp.route("/api/admin/transactions", methods=["GET"])
def admin_transactions():
    if not require_admin():
        return error("Administrator access required.", 401)
    search = str(request.args.get("search") or "").strip().lower()
    status = str(request.args.get("status") or "All")
    rows = fetch_all(
        """SELECT id,transaction_type,related_order_id,user_email,payment_method,amount,
                  payment_status,is_simulated,
                  to_char(created_at,'YYYY-MM-DD HH24:MI') AS date
           FROM transactions ORDER BY created_at DESC"""
    )
    filtered = [
        row for row in rows
        if (not search or search in (str(row["id"]) + " " + str(row["user_email"] or "") + " " + str(row["related_order_id"] or "")).lower())
        and (status == "All" or row["payment_status"] == status)
    ]
    return jsonify({"success": True, "transactions": filtered})


@admin_bp.route("/api/admin/categories", methods=["GET", "POST"])
def admin_categories():
    if not require_admin():
        return error("Administrator access required.", 401)
    if request.method == "POST":
        data = get_json_dict()
        name = str(data.get("name") or "").strip()
        icon = str(data.get("icon") or "fa-tags").strip()
        if not name:
            return error("Category name is required.")
        if fetch_one("SELECT id FROM categories WHERE lower(name)=lower(%s)", (name,)):
            return error("Category already exists.", 409)
        execute("INSERT INTO categories (name,icon,is_active) VALUES (%s,%s,TRUE)", (name, icon))
        return jsonify({"success": True})
    rows = fetch_all(
        """SELECT c.id,c.name,c.icon,c.is_active,c.sort_order,
                  COUNT(s.id) AS subcategory_count
           FROM categories c
           LEFT JOIN subcategories s ON s.category_id=c.id
           GROUP BY c.id,c.name,c.icon,c.is_active,c.sort_order
           ORDER BY c.sort_order,c.name"""
    )
    return jsonify({"success": True, "categories": rows})


@admin_bp.route("/api/admin/categories/<int:category_id>", methods=["PUT"])
def update_admin_category(category_id):
    if not require_admin():
        return error("Administrator access required.", 401)
    data = get_json_dict()
    name = str(data.get("name") or "").strip()
    icon = str(data.get("icon") or "").strip()
    is_active = data.get("is_active")
    if name:
        if fetch_one("SELECT id FROM categories WHERE lower(name)=lower(%s) AND id<>%s", (name, category_id)):
            return error("Category name already exists.", 409)
        execute("UPDATE categories SET name=%s WHERE id=%s", (name, category_id))
    if icon:
        execute("UPDATE categories SET icon=%s WHERE id=%s", (icon, category_id))
    if is_active is not None:
        execute("UPDATE categories SET is_active=%s WHERE id=%s", (bool(is_active), category_id))
    return jsonify({"success": True})


@admin_bp.route("/api/admin/categories/<int:category_id>/subcategories", methods=["GET", "POST"])
def admin_subcategories(category_id):
    if not require_admin():
        return error("Administrator access required.", 401)
    if request.method == "POST":
        data = get_json_dict()
        name = str(data.get("name") or "").strip()
        if not name:
            return error("Subcategory name is required.")
        if fetch_one(
            "SELECT id FROM subcategories WHERE category_id=%s AND lower(name)=lower(%s)",
            (category_id, name),
        ):
            return error("Subcategory already exists.", 409)
        execute(
            "INSERT INTO subcategories (category_id,name,is_active) VALUES (%s,%s,TRUE)",
            (category_id, name),
        )
        return jsonify({"success": True})
    rows = fetch_all(
        "SELECT id,name,is_active,sort_order FROM subcategories WHERE category_id=%s ORDER BY sort_order,name",
        (category_id,),
    )
    return jsonify({"success": True, "subcategories": rows})


@admin_bp.route("/api/admin/subcategories/<int:subcategory_id>", methods=["PUT"])
def update_admin_subcategory(subcategory_id):
    if not require_admin():
        return error("Administrator access required.", 401)
    data = get_json_dict()
    name = str(data.get("name") or "").strip()
    is_active = data.get("is_active")
    if name:
        execute("UPDATE subcategories SET name=%s WHERE id=%s", (name, subcategory_id))
    if is_active is not None:
        execute("UPDATE subcategories SET is_active=%s WHERE id=%s", (bool(is_active), subcategory_id))
    return jsonify({"success": True})


@admin_bp.route("/api/admin/reports", methods=["GET"])
def admin_reports():
    if not require_admin():
        return error("Administrator access required.", 401)
    totals = {
        "users": fetch_one("SELECT COUNT(*) AS count FROM users")["count"],
        "products": fetch_one("SELECT COUNT(*) AS count FROM listings")["count"],
        "orders": fetch_one("SELECT COUNT(*) AS count FROM orders")["count"],
    }
    products_by_category = fetch_all(
        "SELECT category,COUNT(*) AS count FROM listings GROUP BY category ORDER BY count DESC"
    )
    orders_by_status = fetch_all(
        "SELECT order_status AS status,COUNT(*) AS count FROM orders GROUP BY order_status ORDER BY count DESC"
    )
    popular_products = fetch_all(
        "SELECT title,views FROM listings ORDER BY views DESC,id DESC LIMIT 10"
    )
    active_sellers = fetch_all(
        """SELECT seller,COUNT(*) AS product_count
           FROM listings GROUP BY seller ORDER BY product_count DESC LIMIT 10"""
    )
    plans = fetch_all(
        "SELECT plan_name AS name,COUNT(*) AS count FROM seller_subscriptions GROUP BY plan_name ORDER BY count DESC"
    )
    return jsonify({
        "success": True,
        "totals": totals,
        "products_by_category": products_by_category,
        "orders_by_status": orders_by_status,
        "popular_products": popular_products,
        "active_sellers": active_sellers,
        "plan_distribution": plans,
    })
