"""The life of an order: simulated payment, escrow, status changes and parcel tracking.

    Pending --seller confirms--> Confirmed --seller ships--> Shipped
            --station receives--> Delivered --buyer confirms--> Completed
    Cancelled is possible until the parcel reaches the pickup station; the buyer is refunded.

Everything about money is SIMULATED: nothing real is charged. The escrow is simply a status
on the order:  Held (paid, waiting)  ->  Released (paid out to the seller)  or  Refunded.
Every change of status also adds a line to the parcel's tracking history.
"""
import secrets
from datetime import datetime, timezone

from database import fetch_all, fetch_one, get_cursor

PAYMENT_METHODS = {          # name shown to the user -> short code used in the payment reference
    "Card": "CARD",
    "Mobile Wallet": "WALLET",
    "Fawry": "FAWRY",
    "InstaPay": "INSTA",
}
STATUSES = ["Pending", "Confirmed", "Shipped", "Delivered", "Completed"]   # the forward path
ESCROW_FEE_RATE = 0.03
SHIPPING_SAME_GOVERNORATE = 40
SHIPPING_OTHER_GOVERNORATE = 120

PARCEL_STATUS = {
    "Pending": "Order placed - waiting for the seller",
    "Confirmed": "Seller confirmed - waiting for drop-off",
    "Shipped": "In transit to the pickup station",
    "Delivered": "Ready for pickup at the station",
    "Completed": "Completed - payment released to the seller",
    "Cancelled": "Cancelled - buyer refunded",
}

# action -> (status it needs, status it leads to, who may do it)
FORWARD = {
    "confirm": ("Pending", "Confirmed", {"seller"}),
    "ship": ("Confirmed", "Shipped", {"seller"}),
    "arrive": ("Shipped", "Delivered", {"admin"}),
    "receive": ("Delivered", "Completed", {"buyer"}),
}
CANCELLABLE = {
    "buyer": {"Pending", "Confirmed"},
    "seller": {"Pending", "Confirmed"},
    "admin": {"Pending", "Confirmed", "Shipped", "Delivered"},
}


class OrderError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _stamp():
    try:
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("Africa/Cairo"))
    except Exception:
        now = datetime.now(timezone.utc)
    return now.strftime("%b %d, %I:%M %p")


def _same(a, b):
    return str(a or "").strip().lower() == str(b or "").strip().lower()


def quote(item_price, listing_governorate, station_governorate):
    """What the buyer pays: item + shipping (cheaper inside one governorate) + 3% escrow fee."""
    shipping = SHIPPING_SAME_GOVERNORATE if _same(listing_governorate, station_governorate) else SHIPPING_OTHER_GOVERNORATE
    fee = round(item_price * ESCROW_FEE_RATE)
    return {
        "item_price": item_price,
        "shipping_fee": shipping,
        "escrow_fee": fee,
        "total": round(item_price + shipping + fee, 2),
        "same_governorate": shipping == SHIPPING_SAME_GOVERNORATE,
    }


def get_quote(listing_id, station_id):
    listing = fetch_one("SELECT id, price, governorate, status FROM listings WHERE id=%s", (listing_id,))
    if not listing:
        raise OrderError("Product not found", 404)
    station = fetch_one("SELECT id, name, governorate FROM stations WHERE id=%s", (station_id,))
    if not station:
        raise OrderError("Choose a pickup station.")
    q = quote(float(listing["price"]), listing["governorate"], station["governorate"])
    q["station"] = station["name"]
    q["station_governorate"] = station["governorate"]
    return q


# ---------------------------------------------------------------- tracking helpers
def _add_step(cur, barcode, step, parcel_status=None):
    cur.execute("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM parcel_history WHERE barcode=%s", (barcode,))
    position = cur.fetchone()["p"]
    cur.execute(
        "INSERT INTO parcel_history (barcode, position, step, event_time) VALUES (%s,%s,%s,%s)",
        (barcode, position, step, _stamp()),
    )
    if parcel_status:
        cur.execute("UPDATE parcels SET status=%s WHERE barcode=%s", (parcel_status, barcode))


def _ensure_parcel(cur, order):
    """Orders made before this feature have no parcel yet: give them one."""
    if order.get("tracking_code"):
        return order["tracking_code"]
    barcode = f"SAHL-{10000 + order['id']}"
    cur.execute("UPDATE orders SET tracking_code=%s WHERE id=%s", (barcode, order["id"]))
    cur.execute(
        """INSERT INTO parcels (barcode, item, status, origin, destination, estimated_delivery)
           VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT (barcode) DO NOTHING""",
        (barcode, order["product_name"], PARCEL_STATUS.get(order["order_status"], PARCEL_STATUS["Pending"]),
         "Seller drop-off", order.get("pickup_station") or "Pickup station", "2-3 days"),
    )
    _add_step(cur, barcode, "Order placed")
    order["tracking_code"] = barcode
    return barcode


# ---------------------------------------------------------------- create
def create_order(buyer, listing_id, payment_method, station_id):
    if payment_method not in PAYMENT_METHODS:
        raise OrderError("Choose a payment method.")
    with get_cursor(commit=True) as cur:
        cur.execute(
            """SELECT id, title, price, status, seller, seller_email, governorate
               FROM listings WHERE id=%s FOR UPDATE""",
            (listing_id,),
        )
        listing = cur.fetchone()
        if not listing:
            raise OrderError("Product not found", 404)
        if listing["status"] != "Active":
            raise OrderError("This item is no longer available.", 409)
        seller_email = listing["seller_email"] or listing["seller"]
        if _same(seller_email, buyer["email"]):
            raise OrderError("You cannot buy your own item.")
        cur.execute("SELECT id, name, governorate FROM stations WHERE id=%s", (station_id,))
        station = cur.fetchone()
        if not station:
            raise OrderError("Choose a pickup station.")

        q = quote(float(listing["price"]), listing["governorate"], station["governorate"])
        reference = f"SIM-{PAYMENT_METHODS[payment_method]}-{secrets.token_hex(3).upper()}"   # simulated payment
        cur.execute(
            """INSERT INTO orders
                   (buyer_email, seller_email, listing_id, product_name, total_price, item_price,
                    shipping_fee, escrow_fee, payment_method, payment_status, payment_reference,
                    escrow_status, order_status, pickup_station, pickup_governorate)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,'Successful',%s,'Held','Pending',%s,%s)
               RETURNING id""",
            (buyer["email"], seller_email, listing["id"], listing["title"], q["total"], q["item_price"],
             q["shipping_fee"], q["escrow_fee"], payment_method, reference,
             station["name"], station["governorate"]),
        )
        order_id = cur.fetchone()["id"]
        barcode = f"SAHL-{10000 + order_id}"
        cur.execute("UPDATE orders SET tracking_code=%s WHERE id=%s", (barcode, order_id))
        cur.execute(
            """INSERT INTO parcels (barcode, item, status, origin, destination, estimated_delivery)
               VALUES (%s,%s,%s,%s,%s,%s)""",
            (barcode, listing["title"], PARCEL_STATUS["Pending"], f"{listing['governorate']} (seller drop-off)",
             f"{station['governorate']} ({station['name']})", "1 day" if q["same_governorate"] else "2-3 days"),
        )
        _add_step(cur, barcode, f"Order placed - {q['total']:,.0f} EGP held in escrow (payment {reference})")
        cur.execute(
            """INSERT INTO transactions
                   (transaction_type, related_order_id, user_email, payment_method, amount, payment_status, is_simulated)
               VALUES ('Order',%s,%s,%s,%s,'Successful',TRUE)""",
            (order_id, buyer["email"], payment_method, q["total"]),
        )
        cur.execute("UPDATE listings SET status='Sold' WHERE id=%s", (listing["id"],))
    return {"id": order_id, "status": "Pending", "tracking_code": barcode,
            "payment_reference": reference, **q}


# ---------------------------------------------------------------- status changes
def allowed_actions(order, role):
    status = order["order_status"]
    actions = [a for a, (needs, _to, who) in FORWARD.items() if status == needs and role in who]
    if status in CANCELLABLE.get(role, set()):
        actions.append("cancel")
    return actions


def _apply(cur, order, new_status):
    """Move one order to new_status and do everything that goes with it (history, escrow, listing)."""
    barcode = _ensure_parcel(cur, order)
    cur.execute("UPDATE orders SET order_status=%s, updated_at=now() WHERE id=%s", (new_status, order["id"]))
    seller = order["seller_email"]
    if new_status == "Confirmed":
        step = "Seller confirmed the order"
    elif new_status == "Shipped":
        cur.execute(
            "SELECT name FROM stations WHERE governorate ILIKE %s ORDER BY sort_order LIMIT 1",
            (_origin_governorate(cur, order),),
        )
        origin = cur.fetchone()
        step = f"Seller dropped the parcel at {origin['name'] if origin else 'a Sahl station'} - in transit to {order['pickup_station'] or 'the pickup station'}"
    elif new_status == "Delivered":
        step = f"Arrived at {order['pickup_station'] or 'the pickup station'} - ready for pickup. Inspect it before confirming."
    elif new_status == "Completed":
        paid_out = order["item_price"] if order.get("item_price") is not None else order["total_price"]
        cur.execute("UPDATE orders SET escrow_status='Released' WHERE id=%s", (order["id"],))
        cur.execute(
            """INSERT INTO transactions
                   (transaction_type, related_order_id, user_email, payment_method, amount, payment_status, is_simulated)
               VALUES ('Escrow Release',%s,%s,%s,%s,'Successful',TRUE)""",
            (order["id"], seller, order["payment_method"], paid_out),
        )
        step = f"Buyer inspected and confirmed - {paid_out:,.0f} EGP released to the seller"
    elif new_status == "Cancelled":
        cur.execute("UPDATE orders SET escrow_status='Refunded', payment_status='Refunded' WHERE id=%s", (order["id"],))
        cur.execute(
            """INSERT INTO transactions
                   (transaction_type, related_order_id, user_email, payment_method, amount, payment_status, is_simulated)
               VALUES ('Refund',%s,%s,%s,%s,'Refunded',TRUE)""",
            (order["id"], order["buyer_email"], order["payment_method"], order["total_price"]),
        )
        cur.execute("UPDATE listings SET status='Active' WHERE id=%s AND status='Sold'", (order["listing_id"],))
        step = "Order cancelled - the buyer was refunded and the item is back on sale"
    else:
        raise OrderError("Unknown status.")
    _add_step(cur, barcode, step, PARCEL_STATUS[new_status])
    order["order_status"] = new_status


def _origin_governorate(cur, order):
    cur.execute("SELECT governorate FROM listings WHERE id=%s", (order["listing_id"],))
    row = cur.fetchone()
    return (row["governorate"] if row else "") or ""


def _lock(cur, order_id):
    cur.execute("SELECT * FROM orders WHERE id=%s FOR UPDATE", (order_id,))
    order = cur.fetchone()
    if not order:
        raise OrderError("Order not found", 404)
    return dict(order)


def act(order_id, action, email):
    """A buyer or seller presses a button: confirm, ship, receive or cancel."""
    if action == "arrive":
        raise OrderError("Only station staff (the admin) can mark a parcel as arrived.", 403)
    if action not in FORWARD and action != "cancel":
        raise OrderError("Unknown action.", 404)
    with get_cursor(commit=True) as cur:
        order = _lock(cur, order_id)
        roles = set()
        if _same(order["buyer_email"], email):
            roles.add("buyer")
        if _same(order["seller_email"], email):
            roles.add("seller")
        if not roles:
            raise OrderError("This is not your order.", 403)
        role = next((r for r in ("buyer", "seller") if r in roles and action in allowed_actions(order, r)), None)
        if not role:
            raise OrderError(f"You cannot {action} an order that is {order['order_status']}.", 409)
        _apply(cur, order, "Cancelled" if action == "cancel" else FORWARD[action][1])
        return order["order_status"]


def _index(status):
    return STATUSES.index(status) if status in STATUSES else 1     # an old "Processing" order counts as Confirmed


def admin_set_status(order_id, target):
    """The admin picks a status: move forward (running every step in between) or cancel."""
    with get_cursor(commit=True) as cur:
        order = _lock(cur, order_id)
        current = order["order_status"]
        if target == current:
            return current
        if target == "Cancelled":
            if "cancel" not in allowed_actions(order, "admin"):
                raise OrderError(f"A {current} order can no longer be cancelled.", 409)
            _apply(cur, order, "Cancelled")
            return "Cancelled"
        if target not in STATUSES:
            raise OrderError("Invalid order status.")
        if current in ("Completed", "Cancelled"):
            raise OrderError(f"This order is already {current}.", 409)
        if _index(target) <= _index(current):
            raise OrderError("An order cannot move backwards.", 409)
        for status in STATUSES[_index(current) + 1:_index(target) + 1]:
            _apply(cur, order, status)
        return target


# ---------------------------------------------------------------- read
def list_orders(email):
    rows = fetch_all(
        """SELECT o.id, o.listing_id, o.product_name, o.buyer_email, o.seller_email,
                  o.total_price, COALESCE(o.item_price, o.total_price) AS item_price,
                  o.shipping_fee, o.escrow_fee, o.payment_method, o.payment_status, o.payment_reference,
                  o.escrow_status, o.order_status, o.pickup_station, o.pickup_governorate, o.tracking_code,
                  to_char(o.created_at,'YYYY-MM-DD HH24:MI') AS date,
                  l.image, ub.name AS buyer_name, us.name AS seller_name
           FROM orders o
           LEFT JOIN listings l ON l.id = o.listing_id
           LEFT JOIN users ub ON ub.email = o.buyer_email
           LEFT JOIN users us ON lower(us.email) = lower(o.seller_email)
           WHERE lower(o.buyer_email) = lower(%s) OR lower(o.seller_email) = lower(%s)
           ORDER BY o.created_at DESC, o.id DESC""",
        (email, email),
    )
    result = {"buying": [], "selling": []}
    for row in rows:
        role = "buyer" if _same(row["buyer_email"], email) else "seller"
        row["actions"] = allowed_actions(row, role)
        result["buying" if role == "buyer" else "selling"].append(row)
    return result
