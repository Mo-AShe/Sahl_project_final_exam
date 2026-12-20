"""Create the tables and add the stations + sample parcels (safe to re-run)."""
import os
import sys

# These scripts live in Backend/scripts but use the modules in Backend (database, config...)
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from database import get_connection
from category_system import CATEGORY_SYSTEM, normalize_keywords
from werkzeug.security import generate_password_hash

STATIONS = [
    ("st-nasr", "Nasr City Central Station Hub", "Cairo", "45 Abbas El Akkad St, Ground Floor", "Operational", 1),
    ("st-dokki", "Dokki Station Branch", "Giza", "12 El Tahrir Street, Dokki", "Operational", 2),
    ("st-smouha", "Smouha Hub Station", "Alexandria", "Victor Emanuel Square, Smouha", "Operational", 3),
    ("st-faiyum", "Faiyum City Center Partner Station", "Faiyum", "El Bosta Street, Near Faiyum Post Office", "Operational", 4),
    ("st-luxor", "Luxor Station Drop-Off", "Luxor", "Al Mahatta Street, Opposite Train Station", "Operational", 5),
    ("st-zagazig", "Zagazig University Hub", "Sharqia", "Al Galaa Street, Zagazig", "Operational", 6),
]

PARCELS = [
    ("SAHL-1001", "iPhone 13 Pro (128GB)", "In Transit", "Nasr City Station", "Smouha Alex Station", "Tomorrow", [
        ("Today, 10:15 AM", "Dropped off at Nasr City Station"),
        ("Today, 02:30 PM", "Escrow Payment Locked"),
        ("Today, 05:00 PM", "Dispatched via Regional Courier"),
    ]),
    ("SAHL-1002", "Sony PlayStation 5 Console", "Ready for Pickup", "Smouha Station", "Dokki Station", "Today", [
        ("Yesterday, 11:00 AM", "Dropped off at Smouha Station"),
        ("Yesterday, 01:20 PM", "Escrow Locked"),
        ("Today, 09:00 AM", "Arrived at Destination Station"),
        ("Today, 09:15 AM", "Ready for Buyer Inspection"),
    ]),
    ("SAHL-1003", "Dell XPS 15 Laptop", "Completed", "Cairo Station", "Giza Station", "Delivered", [
        ("Oct 28, 09:00 AM", "Dropped off at Station"),
        ("Oct 28, 04:00 PM", "Arrived at Station"),
        ("Oct 29, 02:00 PM", "Inspected & Collected by Buyer"),
        ("Oct 29, 02:05 PM", "Escrow Released to Seller"),
    ]),
]


def main():
    schema = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sql", "schema.sql")
    with open(schema, encoding="utf-8") as f:
        sql = f.read()
    conn = get_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(sql)
            # Every existing account gets its starting recommendation weights (CB 50% / CF 50%).
            # The id is built the same way as the app does: "u_" + first 32 chars of sha256(email).
            cur.execute(
                """INSERT INTO user_recommendation_weights (visitor_id)
                   SELECT 'u_' || substr(encode(sha256(convert_to(email, 'UTF8')), 'hex'), 1, 32) FROM users
                   ON CONFLICT (visitor_id) DO NOTHING"""
            )
            cur.execute(
                """UPDATE users SET role='admin' WHERE lower(email)=lower(%s)""",
                ("Adminmail@gmail.com",),
            )
            cur.execute(
                """UPDATE users SET role='seller'
                   WHERE email IN (SELECT DISTINCT seller_email FROM listings WHERE seller_email IS NOT NULL)"""
            )
            cur.execute(
                """INSERT INTO subscription_plans (name, price, duration_days, is_active) VALUES
                   ('Free',0,30,TRUE),
                   ('Basic',99,60,TRUE),
                   ('Premium',199,90,TRUE),
                   ('Business',399,180,TRUE)
                   ON CONFLICT (name) DO NOTHING"""
            )
            cur.execute(
                """INSERT INTO admin_users (username, password_hash, role)
                   VALUES (%s,%s,'admin')
                   ON CONFLICT (username) DO NOTHING""",
                ("admin", generate_password_hash("Admin@123")),
            )
            cur.execute(
                """INSERT INTO admin_users (username, password_hash, role)
                   SELECT email, password_hash, 'admin'
                   FROM users
                   WHERE lower(email) = lower(%s)
                   ON CONFLICT (username) DO UPDATE
                   SET password_hash = EXCLUDED.password_hash,
                       role = 'admin'""",
                ("Adminmail@gmail.com",),
            )
            cur.execute("SELECT email FROM users")
            for user in cur.fetchall():
                cur.execute(
                    """INSERT INTO seller_subscriptions (user_email, plan_name, started_at, expires_at)
                       VALUES (%s,'Free',CURRENT_DATE,CURRENT_DATE + 30)
                       ON CONFLICT (user_email) DO NOTHING""",
                    (user["email"],),
                )
            for pos, (name, definition) in enumerate(CATEGORY_SYSTEM.items(), start=1):
                cur.execute(
                    """INSERT INTO categories (name, icon, sort_order)
                       VALUES (%s,%s,%s)
                       ON CONFLICT (name) DO UPDATE SET icon=EXCLUDED.icon, sort_order=EXCLUDED.sort_order
                       RETURNING id""",
                    (name, definition["icon"], pos),
                )
                category_id = cur.fetchone()["id"]
                for sub_pos, (sub_name, suggested) in enumerate(definition["subcategories"].items(), start=1):
                    cur.execute(
                        """INSERT INTO subcategories (category_id, name, sort_order)
                           VALUES (%s,%s,%s)
                           ON CONFLICT (category_id, name) DO UPDATE SET sort_order=EXCLUDED.sort_order
                           RETURNING id""",
                        (category_id, sub_name, sub_pos),
                    )
                    subcategory_id = cur.fetchone()["id"]
                    for keyword in normalize_keywords(suggested):
                        cur.execute(
                            """INSERT INTO category_keywords (category_id, subcategory_id, keyword)
                               VALUES (%s,%s,%s) ON CONFLICT DO NOTHING""",
                            (category_id, subcategory_id, keyword),
                        )
                for keyword in normalize_keywords(definition["keywords"]):
                    cur.execute(
                        """INSERT INTO category_keywords (category_id, subcategory_id, keyword)
                           VALUES (%s,NULL,%s) ON CONFLICT DO NOTHING""",
                        (category_id, keyword),
                    )

            cur.execute(
                """UPDATE listings SET category = CASE category
                   WHEN 'Electronics' THEN 'Electronics & Computers'
                   WHEN 'Mobile Phones' THEN 'Phones & Tablets'
                   WHEN 'Fashion' THEN 'Fashion & Accessories'
                   WHEN 'Home & Furniture' THEN 'Home & Furniture'
                   WHEN 'Baby Items' THEN 'Baby & Kids'
                   ELSE category END
                   WHERE category IN ('Electronics','Mobile Phones','Fashion','Home & Furniture','Baby Items')"""
            )
            cur.execute("SELECT id, keywords FROM listings")
            for listing in cur.fetchall():
                cur.execute("DELETE FROM listing_keywords WHERE listing_id = %s", (listing["id"],))
                for keyword in normalize_keywords(str(listing["keywords"] or "").split(",")):
                    cur.execute(
                        "INSERT INTO listing_keywords (listing_id, keyword) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                        (listing["id"], keyword),
                    )
            for s in STATIONS:
                cur.execute(
                    """INSERT INTO stations (id, name, governorate, address, status, sort_order)
                       VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT (id) DO NOTHING""", s)
            # ALL_GOVERNORATE_STATIONS: every one of Egypt's 27 governorates needs a pickup station.
            # Governorates that already have one are left alone.
            cur.execute("""
INSERT INTO stations (id, name, governorate, address, status, sort_order)
SELECT 'STN-' || g.code || '-01',
       g.name || ' Station - Sahl Partner Point',
       g.name,
       'Main square, ' || g.name,
       'Active (Capacity: ' || (20 + (g.ord * 7) % 60) || '%)',
       100 + g.ord
FROM (VALUES
  ('Cairo','CAI',1), ('Giza','GIZ',2), ('Alexandria','ALX',3), ('Qalyubia','QLY',4),
  ('Port Said','PSD',5), ('Suez','SUZ',6), ('Dakahlia','DKH',7), ('Sharqia','SHR',8),
  ('Gharbia','GHR',9), ('Monufia','MNF',10), ('Beheira','BHR',11), ('Kafr El Sheikh','KFS',12),
  ('Damietta','DMT',13), ('Ismailia','ISM',14), ('Faiyum','FYM',15), ('Beni Suef','BNS',16),
  ('Minya','MNY',17), ('Assiut','AST',18), ('Sohag','SOH',19), ('Qena','QNA',20),
  ('Luxor','LUX',21), ('Aswan','ASW',22), ('Red Sea','RSS',23), ('New Valley','NVL',24),
  ('Matrouh','MAT',25), ('North Sinai','NSN',26), ('South Sinai','SSN',27)
) AS g(name, code, ord)
WHERE NOT EXISTS (SELECT 1 FROM stations s WHERE lower(s.governorate) = lower(g.name))
ON CONFLICT (id) DO NOTHING;
""")
            for code, item, status, origin, dest, eta, history in PARCELS:
                cur.execute(
                    """INSERT INTO parcels (barcode, item, status, origin, destination, estimated_delivery)
                       VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT (barcode) DO NOTHING""",
                    (code, item, status, origin, dest, eta))
                for pos, (t, step) in enumerate(history):
                    cur.execute(
                        """INSERT INTO parcel_history (barcode, position, step, event_time)
                           VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING""", (code, pos, step, t))
        conn.commit()
    finally:
        conn.close()
    print("Database ready.")


if __name__ == "__main__":
    main()
