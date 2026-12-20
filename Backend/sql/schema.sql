CREATE TABLE IF NOT EXISTS users (
    email         TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    phone         TEXT NOT NULL DEFAULT '',
    governorate   TEXT NOT NULL DEFAULT 'Cairo',
    role          TEXT NOT NULL DEFAULT 'buyer',
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    email      TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS seller_subscriptions (
    user_email   TEXT PRIMARY KEY REFERENCES users(email) ON DELETE CASCADE,
    plan_name    TEXT NOT NULL DEFAULT 'Free',
    started_at   DATE NOT NULL DEFAULT CURRENT_DATE,
    expires_at   DATE NOT NULL DEFAULT (CURRENT_DATE + 30),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_users (
    username       TEXT PRIMARY KEY,
    password_hash  TEXT NOT NULL,
    role           TEXT NOT NULL DEFAULT 'admin',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_sessions (
    token          TEXT PRIMARY KEY,
    username       TEXT NOT NULL REFERENCES admin_users(username) ON DELETE CASCADE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS listings (
    id          SERIAL PRIMARY KEY,
    title       TEXT NOT NULL,
    price       DOUBLE PRECISION NOT NULL CHECK (price > 0),
    category    TEXT NOT NULL,
    governorate TEXT NOT NULL,
    condition   TEXT NOT NULL,
    image       TEXT NOT NULL,
    image_data  BYTEA,
    image_content_type TEXT,
    seller      TEXT NOT NULL,
    seller_email TEXT,
    keywords    TEXT NOT NULL DEFAULT '',
    subcategory TEXT NOT NULL DEFAULT '',
    attributes  JSONB NOT NULL DEFAULT '{}'::jsonb,
    date        DATE NOT NULL DEFAULT CURRENT_DATE,
    views       INTEGER NOT NULL DEFAULT 0,
    is_seed     BOOLEAN NOT NULL DEFAULT FALSE,
    status      TEXT NOT NULL DEFAULT 'Active',
    rejection_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_listings_category    ON listings (category);
CREATE INDEX IF NOT EXISTS idx_listings_governorate ON listings (governorate);
ALTER TABLE listings ADD COLUMN IF NOT EXISTS image_data BYTEA;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS image_content_type TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS seller_email TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS keywords TEXT NOT NULL DEFAULT '';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS subcategory TEXT NOT NULL DEFAULT '';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS attributes JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Active';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'buyer';
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS categories (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS subcategories (
    id SERIAL PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE(category_id, name)
);

CREATE TABLE IF NOT EXISTS category_keywords (
    id SERIAL PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    subcategory_id INTEGER REFERENCES subcategories(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL,
    UNIQUE(category_id, subcategory_id, keyword)
);

ALTER TABLE categories ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE subcategories ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS listing_keywords (
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL,
    PRIMARY KEY (listing_id, keyword)
);
CREATE INDEX IF NOT EXISTS idx_listing_keywords_keyword ON listing_keywords(keyword);
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_keywords_main_unique
    ON category_keywords(category_id, keyword) WHERE subcategory_id IS NULL;

CREATE TABLE IF NOT EXISTS subscription_plans (
    name TEXT PRIMARY KEY,
    price DOUBLE PRECISION NOT NULL CHECK (price >= 0),
    duration_days INTEGER NOT NULL CHECK (duration_days > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    buyer_email TEXT NOT NULL REFERENCES users(email),
    seller_email TEXT NOT NULL,
    listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    total_price DOUBLE PRECISION NOT NULL CHECK (total_price >= 0),
    payment_method TEXT NOT NULL,
    payment_status TEXT NOT NULL DEFAULT 'Pending',
    order_status TEXT NOT NULL DEFAULT 'Pending',
    pickup_station TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer_email);
CREATE INDEX IF NOT EXISTS idx_orders_seller ON orders(seller_email);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(order_status);

CREATE TABLE IF NOT EXISTS transactions (
    id SERIAL PRIMARY KEY,
    transaction_type TEXT NOT NULL,
    related_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    user_email TEXT,
    payment_method TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL CHECK (amount >= 0),
    payment_status TEXT NOT NULL DEFAULT 'Pending',
    is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_email);
CREATE INDEX IF NOT EXISTS idx_transactions_created ON transactions(created_at);

-- One pair of recommendation weights per user (CB % and CF %), changed by that user's own
-- activity. Both are 0-100 and always add up to 100. (The old shared table
-- recommendation_weights is no longer used.)
CREATE TABLE IF NOT EXISTS user_recommendation_weights (
    visitor_id TEXT PRIMARY KEY,
    content_weight INTEGER NOT NULL DEFAULT 50 CHECK (content_weight BETWEEN 0 AND 100),
    collaborative_weight INTEGER NOT NULL DEFAULT 50 CHECK (collaborative_weight BETWEEN 0 AND 100),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (content_weight + collaborative_weight = 100)
);

CREATE TABLE IF NOT EXISTS recommendation_events (
    id SERIAL PRIMARY KEY,
    visitor_id TEXT NOT NULL,
    recommended_listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    source_listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL,
    success_weight DOUBLE PRECISION NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recommendation_events_visitor
    ON recommendation_events(visitor_id);

CREATE TABLE IF NOT EXISTS stations (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    governorate TEXT NOT NULL,
    address     TEXT NOT NULL,
    status      TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS parcels (
    barcode            TEXT PRIMARY KEY,
    item               TEXT NOT NULL,
    status             TEXT NOT NULL,
    origin             TEXT NOT NULL,
    destination        TEXT NOT NULL,
    estimated_delivery TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS parcel_history (
    barcode    TEXT NOT NULL REFERENCES parcels(barcode) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    step       TEXT NOT NULL,
    event_time TEXT NOT NULL,
    PRIMARY KEY (barcode, position)
);

CREATE TABLE IF NOT EXISTS listing_views (
    visitor_id TEXT    NOT NULL,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    PRIMARY KEY (visitor_id, listing_id)
);

-- Recommendation system -------------------------------------------------
-- When a visitor last looked at a listing (recent activity counts more).
ALTER TABLE listing_views ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- How strong the interaction was: view 1, favorite 2, purchase 3 (the strongest is kept).
ALTER TABLE listing_views ADD COLUMN IF NOT EXISTS weight DOUBLE PRECISION NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_listing_views_listing ON listing_views (listing_id);

-- Listings a visitor saved with the heart button (a stronger signal than a view).
CREATE TABLE IF NOT EXISTS favorites (
    visitor_id TEXT    NOT NULL,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (visitor_id, listing_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_visitor ON favorites (visitor_id);

-- ===== ORDER LIFECYCLE + 27 GOVERNORATES (added by apply_order_lifecycle.py) =====
-- What an order needs beyond the basics: fees, escrow state, tracking code, payment reference.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS item_price DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_fee DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS escrow_fee DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS escrow_status TEXT NOT NULL DEFAULT 'Held';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_governorate TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_reference TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_tracking ON orders(tracking_code) WHERE tracking_code IS NOT NULL;
