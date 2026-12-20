"""Show the whole order lifecycle working, step by step (simulated payment, real database).

    python scripts/demo_order_flow.py            # run the demo (adds 2 demo accounts + 1 demo ad)
    python scripts/demo_order_flow.py --cleanup  # remove everything the demo created

Run it from the Backend folder. It talks to the real API code and your real database.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from database import execute, fetch_all, fetch_one  # noqa: E402
from main import app  # noqa: E402
import order_flow  # noqa: E402

BUYER = {"name": "Demo Buyer", "email": "demo.buyer@sahl.test", "password": "DemoPass123", "governorate": "Aswan"}
SELLER = {"name": "Demo Seller", "email": "demo.seller@sahl.test", "password": "DemoPass123", "governorate": "Cairo"}
client = app.test_client()


def say(text=""):
    print(text)


def step(title):
    say(f"\n=== {title}")


def login(person):
    client.post("/api/auth/signup", json=person)          # 409 if it already exists - that is fine
    r = client.post("/api/auth/login", json={"email": person["email"], "password": person["password"]})
    return {"Authorization": f"Bearer {r.get_json()['token']}"}


def order_line(label, headers):
    data = client.get("/api/orders", headers=headers).get_json()
    for key in ("buying", "selling"):
        for o in data[key]:
            if o["product_name"].startswith("[DEMO]"):
                say(f"   {label:<7} sees order #{o['id']}: {o['order_status']:<10} escrow={o['escrow_status']:<8} "
                    f"payment={o['payment_status']:<10} buttons={o['actions']}")
                return o


def cleanup():
    emails = (BUYER["email"], SELLER["email"])
    execute("DELETE FROM parcels WHERE barcode IN (SELECT tracking_code FROM orders WHERE buyer_email = ANY(%s))", (list(emails),))
    execute("DELETE FROM transactions WHERE user_email = ANY(%s)", (list(emails),))
    execute("DELETE FROM orders WHERE buyer_email = ANY(%s)", (list(emails),))
    execute("DELETE FROM listings WHERE seller_email = ANY(%s)", (list(emails),))
    execute("DELETE FROM seller_subscriptions WHERE user_email = ANY(%s)", (list(emails),))
    execute("DELETE FROM users WHERE email = ANY(%s)", (list(emails),))
    say("Demo accounts, demo ad, orders, payments and parcels removed.")


def new_demo_ad(title):
    row = fetch_one(
        """INSERT INTO listings (title, price, category, governorate, condition, image, seller, seller_email)
           VALUES (%s, 2000, 'Electronics & Computers', 'Cairo', 'Good',
                   'https://placehold.co/500x375', %s, %s) RETURNING id""",
        (title, SELLER["name"], SELLER["email"]), commit=True)
    return row["id"]


def main():
    if "--cleanup" in sys.argv:
        return cleanup()
    cleanup()                                  # start from a clean slate
    buyer, seller = login(BUYER), login(SELLER)
    station = fetch_one("SELECT id, name, governorate FROM stations WHERE governorate = 'Aswan' ORDER BY sort_order LIMIT 1")
    say(f"Stations exist for all 27 governorates: {fetch_one('SELECT COUNT(DISTINCT governorate) AS n FROM stations')['n']} governorates have a station.")

    step("1. The seller (Cairo) has an ad. The buyer (Aswan) picks the Aswan station and pays")
    listing_id = new_demo_ad("[DEMO] Lenovo laptop")
    q = client.get(f"/api/orders/quote?listing_id={listing_id}&station_id={station['id']}").get_json()["quote"]
    say(f"   item {q['item_price']:,.0f} + shipping {q['shipping_fee']} (Cairo -> Aswan) + escrow fee {q['escrow_fee']} = {q['total']:,.0f} EGP")
    r = client.post("/api/orders", headers=buyer, json={"listing_id": listing_id, "payment_method": "Card", "station_id": station["id"]})
    order = r.get_json()["order"]
    say(f"   simulated card payment OK, reference {order['payment_reference']}")
    say(f"   order #{order['id']} placed, tracking code {order['tracking_code']}")
    say(f"   the ad is now: {fetch_one('SELECT status FROM listings WHERE id=%s', (listing_id,))['status']} (nobody else can buy it)")
    order_line("buyer", buyer)
    order_line("seller", seller)

    step("2. The seller confirms, then drops the parcel at a station")
    client.post(f"/api/orders/{order['id']}/confirm", headers=seller)
    order_line("seller", seller)
    client.post(f"/api/orders/{order['id']}/ship", headers=seller)
    order_line("seller", seller)

    step("3. The parcel arrives at the buyer's station (done by the admin / station staff)")
    order_flow.admin_set_status(order["id"], "Delivered")
    order_line("buyer", buyer)

    step("4. The buyer inspects the item and releases the payment")
    client.post(f"/api/orders/{order['id']}/receive", headers=buyer)
    o = order_line("buyer", buyer)
    say(f"   escrow: {o['escrow_status']} -> the seller is paid {o['item_price']:,.0f} EGP")

    step("5. Parcel tracking (what the Tracking page shows)")
    parcel = client.get(f"/api/track/{order['tracking_code']}").get_json()["parcel"]
    say(f"   {parcel['barcode']}  |  {parcel['status']}")
    for h in parcel["history"]:
        say(f"   - {h['time']:<14} {h['step']}")

    step("6. A second order is cancelled: buyer refunded, ad back on sale")
    second = new_demo_ad("[DEMO] Dell monitor")
    o2 = client.post("/api/orders", headers=buyer, json={"listing_id": second, "payment_method": "Fawry", "station_id": station["id"]}).get_json()["order"]
    say(f"   order #{o2['id']} paid with Fawry ({o2['payment_reference']}); ad status: {fetch_one('SELECT status FROM listings WHERE id=%s', (second,))['status']}")
    client.post(f"/api/orders/{o2['id']}/cancel", headers=buyer)
    o = order_line("buyer", buyer)
    say(f"   ad status after cancel: {fetch_one('SELECT status FROM listings WHERE id=%s', (second,))['status']}")

    step("7. Money trail (simulated)")
    for t in fetch_all("SELECT transaction_type, user_email, payment_method, amount, payment_status FROM transactions WHERE user_email = ANY(%s) ORDER BY id", ([BUYER['email'], SELLER['email']],)):
        say(f"   {t['transaction_type']:<15} {t['user_email']:<24} {t['payment_method']:<14} {t['amount']:>8,.0f} EGP  {t['payment_status']}")
    say("\nDone. Run with --cleanup to remove the demo data.")


if __name__ == "__main__":
    main()
