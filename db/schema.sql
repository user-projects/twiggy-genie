-- Idempotent: safe to run on every deploy.

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE,                       -- NULL for eval users, who cannot log in
  password_hash text,
  name          text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  diet           text NOT NULL DEFAULT 'nonveg' CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens      text[] NOT NULL DEFAULT '{}',
  city           text NOT NULL,
  address        text NOT NULL,
  lat            double precision NOT NULL,
  lng            double precision NOT NULL,
  default_budget integer CHECK (default_budget > 0),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- One mechanism for browser sessions and MCP tokens. Only the SHA-256 of a token is stored.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('session','mcp','eval')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tokens_user ON tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
  description text NOT NULL,                       -- untrusted: never leaves the server unsanitised
  lat double precision NOT NULL, lng double precision NOT NULL,
  rating real NOT NULL, open_hours text NOT NULL, is_open boolean NOT NULL, price_band smallint NOT NULL
);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id),
  name text NOT NULL, veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL, spice_level smallint NOT NULL, allergens text[] NOT NULL,
  price integer NOT NULL CHECK (price > 0), prep_minutes integer NOT NULL, rating real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);

-- Exactly one active cart per user, so the user id is the key.
CREATE TABLE IF NOT EXISTS carts (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text REFERENCES restaurants(id),
  extra_allergens text[] NOT NULL DEFAULT '{}',    -- stated in chat, only ever tightens the profile
  extra_diet      text CHECK (extra_diet IN ('veg','jain','eggetarian','nonveg')),
  share_code      text UNIQUE,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id  uuid NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  added_by text NOT NULL DEFAULT '',               -- '' = owner, otherwise a group-order guest
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id, added_by)
);

-- A confirmation id is a single-use receipt for one exact cart, for one user, for ten minutes.
CREATE TABLE IF NOT EXISTS confirmations (
  id         text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash  text NOT NULL,
  total      integer NOT NULL,
  stage      smallint NOT NULL DEFAULT 1,          -- 2 = the extra confirmation for orders above Rs 2,000
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id              text PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text NOT NULL REFERENCES restaurants(id),
  confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id), -- a second order from one id is impossible
  total           integer NOT NULL,
  address         text NOT NULL,
  prep_minutes    integer NOT NULL,
  travel_minutes  integer NOT NULL,
  placed_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id   text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id    text NOT NULL REFERENCES dishes(id),
  added_by   text NOT NULL DEFAULT '',
  name       text NOT NULL,
  unit_price integer NOT NULL,                     -- price at the time of ordering
  quantity   integer NOT NULL,
  PRIMARY KEY (order_id, dish_id, added_by)
);

CREATE TABLE IF NOT EXISTS conversations (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (key, window_start)
);
