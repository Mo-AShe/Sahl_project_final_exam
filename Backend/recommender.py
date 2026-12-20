"""Sahl recommendation system: Content-Based + User-Based Collaborative Filtering.

How it works (read top to bottom):
  1. Every user interaction has a strength: View = 1, Favorite = 2, Purchase = 3.
     If a user interacts with a product several times, only the strongest one is kept.
  2. Content-Based (CB): products similar to the ones the user already interacted with.
  3. Collaborative (CF): products liked by users whose behaviour is similar to this user.
  4. When both are available, they are normalised to 0-100 and mixed with this user's own
     CB/CF weights (CB-only and CF-only users use that single method at 100%).
  5. Each new interaction moves that user's weights a little towards the better method.
  6. Users without enough data fall back to CB only, CF only, or popular/recent products.

Only published (Active) products are used everywhere.
The pure calculation functions need no database, so they are easy to test.
"""
import re
import time

from database import execute, fetch_all, fetch_one, get_cursor
from queries import LISTING_COLUMNS

# ============================================================================
# SETTINGS
# ============================================================================
VIEW_WEIGHT = 1.0        # strength of a view
FAVORITE_WEIGHT = 2.0    # strength of a favorite
PURCHASE_WEIGHT = 3.0    # strength of a purchase

W_CATEGORY = 50          # points for the same category
W_BRAND = 30             # points for the same brand
W_KEYWORDS = 20          # points for similar keywords (Jaccard)

START_CB_WEIGHT = 50     # every user starts at CB 50% / CF 50%
CACHE_SECONDS = 20       # how long the product + interaction snapshot is reused

_TOKEN_RE = re.compile(r"\w+", re.UNICODE)

STOPWORDS = {
    "with", "and", "the", "for", "set", "used", "new", "size", "of", "in",
    "pieces", "piece", "condition", "model", "color", "colour", "pcs",
}

BRAND_ALIASES = {
    "apple": {"apple", "iphone", "macbook", "ipad", "airpods", "imac"},
    "samsung": {"samsung", "galaxy"},
    "xiaomi": {"xiaomi", "redmi", "poco"},
    "oppo": {"oppo"},
    "realme": {"realme"},
    "huawei": {"huawei"},
    "sony": {"sony", "playstation", "ps4", "ps5"},
    "microsoft": {"microsoft", "xbox", "surface"},
    "nintendo": {"nintendo", "switch"},
    "dell": {"dell", "xps", "alienware"},
    "hp": {"hp"},
    "lenovo": {"lenovo", "thinkpad", "ideapad"},
    "asus": {"asus", "rog"},
    "canon": {"canon"},
    "nikon": {"nikon"},
    "jbl": {"jbl"},
    "lg": {"lg"},
    "toshiba": {"toshiba"},
    "sharp": {"sharp"},
    "tornado": {"tornado"},
    "carrier": {"carrier"},
    "nike": {"nike", "jordan"},
    "adidas": {"adidas", "ultraboost"},
    "puma": {"puma"},
    "zara": {"zara"},
    "casio": {"casio"},
    "levis": {"levis", "levi"},
    "rayban": {"rayban", "ray"},
    "ikea": {"ikea"},
    "chicco": {"chicco"},
    "fisher": {"fisher"},
}
TOKEN_TO_BRAND = {t: b for b, words in BRAND_ALIASES.items() for t in words}


# ============================================================================
# 1. PRODUCT FEATURES (category, brand, keywords)
# ============================================================================
def prepare_listing(row):
    """Pull the three features used for matching out of a listing row."""
    tokens = _TOKEN_RE.findall(str(row["title"]).lower())
    kw_tokens = _TOKEN_RE.findall(str(row.get("keywords") or "").lower())
    attrs = dict(row.get("attributes") or {})
    brand = attrs.get("Brand") or attrs.get("brand")
    if brand:
        brand = str(brand).strip().lower()
    else:  # no Brand attribute: look for a known brand name inside the title
        brand = next((TOKEN_TO_BRAND[t] for t in tokens if t in TOKEN_TO_BRAND), None)
    keywords = {t for t in tokens if len(t) > 1 and t not in STOPWORDS and t not in TOKEN_TO_BRAND}
    keywords |= {t for t in kw_tokens if len(t) > 1 and t not in STOPWORDS}
    return {"id": row["id"], "title": row["title"], "category": row["category"],
            "brand": brand, "keywords": keywords, "row": dict(row)}


# ============================================================================
# 2. CONTENT-BASED FILTERING (CB)
# ============================================================================
def cb_similarity(a, b):
    """Similarity of two products, 0-100:
    (same category x 50) + (same brand x 30) + (Jaccard keyword similarity x 20)."""
    category_match = 1 if a["category"] == b["category"] else 0
    brand_match = 1 if a["brand"] and a["brand"] == b["brand"] else 0
    union = a["keywords"] | b["keywords"]
    # Jaccard = shared keywords / all keywords of both products (0 to 1)
    jaccard = len(a["keywords"] & b["keywords"]) / len(union) if union else 0.0
    return category_match * W_CATEGORY + brand_match * W_BRAND + jaccard * W_KEYWORDS


def cb_score(candidate, history, by_id):
    """CB score of a candidate = Sum(similarity x interaction weight) / Sum(interaction weights).
    `history` is {product_id: interaction weight} of the user."""
    top = 0.0
    bottom = 0.0
    for product_id, weight in history.items():
        old = by_id.get(product_id)
        if old is None:
            continue
        top += cb_similarity(candidate, old) * weight   # strong interactions count more
        bottom += weight
    return top / bottom if bottom else 0.0


# ============================================================================
# 3. USER-BASED COLLABORATIVE FILTERING (CF)
# ============================================================================
def cosine_similarity(a, b):
    """Cosine similarity of two users. `a` and `b` are {product_id: weight}
    (a missing product means 0 = no interaction). Result is 0 to 1."""
    dot = sum(weight * b[pid] for pid, weight in a.items() if pid in b)
    norm_a = sum(w * w for w in a.values()) ** 0.5
    norm_b = sum(w * w for w in b.values()) ** 0.5
    if dot == 0 or norm_a == 0 or norm_b == 0:
        return 0.0
    return dot / (norm_a * norm_b)


def similar_users(user_id, matrix):
    """Users who behave like `user_id`: {other_user: cosine similarity}, only similarity > 0."""
    mine = matrix.get(user_id, {})
    found = {}
    for other, vector in matrix.items():
        if other != user_id:
            similarity = cosine_similarity(mine, vector)
            if similarity > 0:
                found[other] = similarity
    return found



def cf_scores(similar, matrix, candidate_ids):
    """
    User-based CF score (0-3).

    Considers both:
    - How strongly similar users interacted with a product.
    - How many similar users interacted with it.

    Users who did not interact with a candidate contribute zero.
    The denominator includes ALL similar users.
    """
    total_similarity = sum(similar.values())

    if total_similarity == 0:
        return {pid: 0.0 for pid in candidate_ids}

    scores = {}

    for pid in candidate_ids:
        weighted_score = 0.0

        for other, similarity in similar.items():
            weight = matrix[other].get(pid, 0.0)
            weighted_score += similarity * weight

        scores[pid] = weighted_score / total_similarity

    return scores

# ============================================================================
# 4. NORMALISATION, MODE AND HYBRID SCORE
# ============================================================================
def normalize(scores):
    """Min-Max scaling to 0-100: (score - min) / (max - min) x 100.
    If every score is the same, all get 50."""
    if not scores:
        return {}
    low, high = min(scores.values()), max(scores.values())
    if high == low:
        return {pid: 50.0 for pid in scores}
    return {pid: (s - low) / (high - low) * 100 for pid, s in scores.items()}


def choose_mode(cb_ok, cf_ok, stored_cb, stored_cf):
    """Pick the method from the data that exists. Returns (mode, cb weight %, cf weight %)."""
    if cb_ok and cf_ok:
        return "hybrid", stored_cb, stored_cf      # both available: use the user's weights
    if cb_ok:
        return "content-based", 100, 0
    if cf_ok:
        return "collaborative", 0, 100
    return "cold-start", 0, 0                       # popular / recent products


def rank_products(user_id, matrix, listings, stored_weights):
    """Score every product the user has NOT interacted with yet.

    matrix  = {user: {product_id: weight}}   listings = prepared active products
    Returns a dict with the mode, the weights used, and per-product cb / cf / hybrid scores.
    """
    by_id = {l["id"]: l for l in listings}
    history = {pid: w for pid, w in matrix.get(user_id, {}).items() if pid in by_id}
    candidates = [l["id"] for l in listings if l["id"] not in history]   # never re-recommend

    # Content-Based needs at least one past interaction.
    cb_raw = {pid: cb_score(by_id[pid], history, by_id) for pid in candidates} if history else {}
    # Collaborative needs at least one similar user who touched a candidate.
    similar = similar_users(user_id, matrix) if history else {}
    cf_raw = cf_scores(similar, matrix, candidates)

    cb_ok = bool(cb_raw)
    cf_ok = any(score > 0 for score in cf_raw.values())
    mode, cb_w, cf_w = choose_mode(cb_ok, cf_ok, *stored_weights)

    # An algorithm that is unavailable has NO score (None). It is never treated as a real 0.
    missing = {pid: None for pid in candidates}
    if mode == "hybrid":
        # Only the hybrid path normalises: CB and CF must be on the same 0-100 scale before mixing.
        cb_norm, cf_norm = normalize(cb_raw), normalize(cf_raw)
        # Hybrid Score = (CB weight x CB score) + (CF weight x CF score)   (weights are percents)


        final = {pid: (cb_w * cb_norm[pid] + cf_w * cf_norm[pid]) / 100 for pid in candidates}


    elif mode == "content-based":
        cb_norm, cf_norm = cb_raw, missing      # CB is already 0-100, so show the real similarity
        final = dict(cb_raw)
    elif mode == "collaborative":
        # CF scores run from 1 to 3 (interaction weights): scale to 0-100 for display
        cb_norm, cf_norm = missing, {pid: score / PURCHASE_WEIGHT * 100 for pid, score in cf_raw.items()}
        final = dict(cf_norm)
    else:                                       # cold start: nothing personalised to score
        cb_norm, cf_norm, final = missing, missing, {}

    return {"mode": mode, "cb_weight": cb_w, "cf_weight": cf_w, "cb_ok": cb_ok, "cf_ok": cf_ok,
            "cb": cb_norm, "cf": cf_norm, "hybrid": final, "history": history,
            "similar_users": len(similar), "candidates": candidates}


# ============================================================================
# 5. DYNAMIC WEIGHT ADJUSTMENT (one pair of weights per user)
# ============================================================================
def adjust_weights(cb_weight, cb_average, cf_average, activity_weight):
    """Move the user's CB weight by 1 / 2 / 3 points (view / favorite / purchase) towards
    the method with the higher average normalised score. Returns (new CB %, new CF %).
    Equal averages change nothing. Weights stay between 0 and 100 and always add up to 100."""
    step = int(activity_weight)
    if round(cb_average, 6) > round(cf_average, 6):
        cb_weight += step
    elif round(cf_average, 6) > round(cb_average, 6):
        cb_weight -= step
    cb_weight = max(0, min(100, cb_weight))
    return cb_weight, 100 - cb_weight


def get_user_weights(user_id):
    """(CB %, CF %) saved for this user; new users start at 50 / 50."""
    row = fetch_one(
        "SELECT content_weight, collaborative_weight FROM user_recommendation_weights WHERE visitor_id = %s",
        (user_id,),
    )
    if not row:
        return START_CB_WEIGHT, 100 - START_CB_WEIGHT
    return int(row["content_weight"]), int(row["collaborative_weight"])


def ensure_user_weights(user_id):
    """Give a user their starting weights (50 / 50) if none are stored yet. Safe to call often."""
    execute(
        """INSERT INTO user_recommendation_weights (visitor_id, content_weight, collaborative_weight)
           VALUES (%s, %s, %s) ON CONFLICT (visitor_id) DO NOTHING""",
        (user_id, START_CB_WEIGHT, 100 - START_CB_WEIGHT),
    )


def shift_user_weights(user_id, delta):
    """Add `delta` points to the user's CB weight (and remove them from CF) in ONE statement,
    so two requests arriving together cannot overwrite each other. Stays between 0 and 100."""
    execute(
        """INSERT INTO user_recommendation_weights (visitor_id, content_weight, collaborative_weight)
           VALUES (%(u)s, LEAST(100, GREATEST(0, %(start)s + %(d)s)), 100 - LEAST(100, GREATEST(0, %(start)s + %(d)s)))
           ON CONFLICT (visitor_id) DO UPDATE
               SET content_weight = LEAST(100, GREATEST(0, user_recommendation_weights.content_weight + %(d)s)),
                   collaborative_weight = 100 - LEAST(100, GREATEST(0, user_recommendation_weights.content_weight + %(d)s)),
                   updated_at = now()""",
        {"u": user_id, "start": START_CB_WEIGHT, "d": delta},
    )

def get_distinct_interaction_count(user_id):
    """Count distinct active products interacted with by this user."""
    row = fetch_one(
        """
        SELECT COUNT(*) AS interaction_count
        FROM (
            SELECT lv.listing_id
            FROM listing_views lv
            JOIN listings l ON l.id = lv.listing_id
            WHERE lv.visitor_id = %s
              AND l.status = 'Active'

            UNION

            SELECT f.listing_id
            FROM favorites f
            JOIN listings l ON l.id = f.listing_id
            WHERE f.visitor_id = %s
              AND l.status = 'Active'
        ) AS interactions
        """,
        (user_id, user_id),
    )

    return int(row["interaction_count"] or 0) if row else 0

def update_weights_after_interaction(user_id, activity_weight):
    """Adjust hybrid weights starting from the second distinct interaction."""

    # Count distinct products the user has interacted with
    interaction_count = get_distinct_interaction_count(user_id)

    # Do not adjust weights after the first interaction
    if interaction_count < 2:
        return get_user_weights(user_id)

    data = load_data()
    stored = get_user_weights(user_id)

    result = rank_products(
        user_id,
        data["matrix"],
        data["listings"],
        stored
    )

    if not (result["cb_ok"] and result["cf_ok"]):
        return stored

    cb_average = sum(result["cb"].values()) / len(result["cb"])
    cf_average = sum(result["cf"].values()) / len(result["cf"])

    new = adjust_weights(
        stored[0],
        cb_average,
        cf_average,
        activity_weight
    )

    if new != stored:
        shift_user_weights(user_id, new[0] - stored[0])

    return new
# ============================================================================
# 6. DATABASE: LOAD DATA AND RECORD INTERACTIONS
# ============================================================================
_cache = {"at": 0.0, "data": None}


def load_data():
    """Active products + the user-product interaction matrix (reused for a few seconds).
    matrix = {user: {product_id: 1 | 2 | 3}}; the strongest interaction wins."""
    if _cache["data"] is not None and time.monotonic() - _cache["at"] < CACHE_SECONDS:
        return _cache["data"]
    matrix = {}
    with get_cursor() as cur:
        cur.execute(f"SELECT {LISTING_COLUMNS} FROM listings WHERE status = 'Active' ORDER BY id")
        listings = [prepare_listing(r) for r in cur.fetchall()]
        # Views / purchases (weight 1 or 3 stored in listing_views) of published products
        cur.execute("""SELECT v.visitor_id, v.listing_id, v.weight FROM listing_views v
                       JOIN listings l ON l.id = v.listing_id WHERE l.status = 'Active'""")
        for r in cur.fetchall():
            matrix.setdefault(r["visitor_id"], {})[r["listing_id"]] = float(r["weight"] or VIEW_WEIGHT)
        # Favorites count as 2, unless a purchase (3) is already stored
        cur.execute("""SELECT f.visitor_id, f.listing_id FROM favorites f
                       JOIN listings l ON l.id = f.listing_id WHERE l.status = 'Active'""")
        for r in cur.fetchall():
            row = matrix.setdefault(r["visitor_id"], {})
            row[r["listing_id"]] = max(row.get(r["listing_id"], 0.0), FAVORITE_WEIGHT)
    _cache["data"] = {"listings": listings, "by_id": {l["id"]: l for l in listings}, "matrix": matrix}
    _cache["at"] = time.monotonic()
    return _cache["data"]


def clear_cache():
    """Forget the saved snapshot so the next request sees fresh data."""
    _cache["data"] = None


def record_interaction(user_id, listing_id, activity_weight):
    """Save a view (1), favorite (2) or purchase (3) and update the user's weights.

    Only the strongest interaction per user and product is stored, so repeating the same
    (or a weaker) action changes nothing and the weights are NOT updated again.
    Returns True = new/stronger interaction, False = nothing new, None = product not found."""
    saved = fetch_one(
        """INSERT INTO listing_views (visitor_id, listing_id, weight)
           SELECT %s, id, %s FROM listings WHERE id = %s
           ON CONFLICT (visitor_id, listing_id) DO UPDATE
               SET weight = EXCLUDED.weight, created_at = now()
               WHERE listing_views.weight < EXCLUDED.weight
           RETURNING 1""",
        (user_id, activity_weight, listing_id),
        commit=True,
    )
    if saved:
        clear_cache()
        update_weights_after_interaction(user_id, activity_weight)
        return True
    exists = fetch_one("SELECT 1 FROM listings WHERE id = %s", (listing_id,))
    return False if exists else None


# ============================================================================
# 7. PUBLIC FUNCTIONS USED BY THE API
# ============================================================================
def popular_or_recent(data, seen, limit):
    """Fallback for users without data: most interacted products first, then the newest.
    These are NOT personalised recommendations."""
    popularity = {}
    for vector in data["matrix"].values():
        for pid, weight in vector.items():
            popularity[pid] = popularity.get(pid, 0) + weight
    ids = [l["id"] for l in data["listings"] if l["id"] not in seen]
    ids.sort(key=lambda pid: (-popularity.get(pid, 0), -pid))
    return [dict(data["by_id"][pid]["row"]) for pid in ids[:limit]]


def recommendation_details(user_id, limit=None, create_weights=True):
    """Everything about one user's recommendations (also used by the admin page, which passes
    create_weights=False because looking at a user must not change anything)."""
    if create_weights:
        ensure_user_weights(user_id)      # a new user starts with stored 50 / 50 weights
    data = load_data()
    result = rank_products(user_id, data["matrix"], data["listings"], get_user_weights(user_id))
    if result["mode"] == "cold-start":
        items = (
            popular_or_recent(data, set(result["history"]), limit)
            if create_weights
            else []
        )
    else:
        order = sorted(result["hybrid"], key=lambda pid: (-result["hybrid"][pid], pid))[:limit]
        items = []
        for pid in order:
            item = dict(data["by_id"][pid]["row"])
            item["match"] = int(round(result["hybrid"][pid]))
            # None = that algorithm was not available (no score), which is different from a score of 0
            item["scores"] = {"content": None if result["cb"][pid] is None else round(result["cb"][pid], 2),
                              "collaborative": None if result["cf"][pid] is None else round(result["cf"][pid], 2),
                              "hybrid": round(result["hybrid"][pid], 2)}
            item["personalized"] = True
            items.append(item)
    # The products that shaped the result: the user's strongest interactions first
    top = sorted(result["history"], key=lambda pid: (-result["history"][pid], -pid))[:3]
    based_on = [{"id": pid, "title": data["by_id"][pid]["title"]} for pid in top]
    return {**result, "items": items, "based_on": based_on}


def recommend_for_visitor(user_id, limit=None):
    """'Recommended For You': returns (products, based_on)."""
    details = recommendation_details(user_id, limit)
    return details["items"], details["based_on"]


def collaborative_similar(user_id, source_id, matrix, candidate_ids):
    """Collaborative filtering for the product the user is looking at right now.

    1. The shoppers who interacted with this product are the neighbours.
    2. Each neighbour gets a weight = cosine similarity between the current user and that
       neighbour (the product being viewed counts as at least a view for the current user).
    3. A candidate's score = Sum(similarity x neighbour's interaction) / Sum(similarity),
       counting only neighbours who interacted with the candidate (the normal CF formula).
    Returns ({candidate_id: score}, {neighbour: similarity})."""
    mine = dict(matrix.get(user_id, {}))
    mine[source_id] = max(mine.get(source_id, 0.0), VIEW_WEIGHT)    # the user is viewing it now
    neighbours = {}
    for other, vector in matrix.items():
        if other != user_id and source_id in vector:
            similarity = cosine_similarity(mine, vector)
            if similarity > 0:
                neighbours[other] = similarity
    return cf_scores(neighbours, matrix, candidate_ids), neighbours


def similar_listings(listing_id, user_id=None, limit=None):
    """'Similar ads' on a product page, based on COLLABORATIVE filtering:
    ads that shoppers who also interacted with this ad went on to interact with, weighted by how
    similar those shoppers are to the current user (user_id may be None for an anonymous visitor).

    Ads with no collaborative evidence come after, ranked by content similarity, so the section is
    not half empty on a young marketplace. Each item says which method placed it ("via").
    Returns None if the product isn't published."""
    data = load_data()
    source = data["by_id"].get(listing_id)
    if source is None:
        return None
    others = [l for l in data["listings"] if l["id"] != listing_id]
    cf, _ = collaborative_similar(user_id, listing_id, data["matrix"], [l["id"] for l in others])
    liked = sorted((pid for pid in cf if cf[pid] > 0), key=lambda pid: (-cf[pid], pid))
    cb = {l["id"]: cb_similarity(source, l) for l in others if cf[l["id"]] == 0}
    rest = sorted(cb, key=lambda pid: (-cb[pid], pid))
    items = []
    for pid in (liked + rest)[:limit]:
        item = dict(data["by_id"][pid]["row"])
        if pid in cf and cf[pid] > 0:
            item["match"] = int(round(cf[pid] / PURCHASE_WEIGHT * 100))   # CF runs 1-3: show as 0-100
            item["via"] = "collaborative"
        else:
            item["match"] = int(round(cb[pid]))
            item["via"] = "content-based"
        items.append(item)
    return items
