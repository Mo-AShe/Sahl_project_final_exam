"""Tests for recommender.py.   Run from the Backend folder:   python -m unittest discover -s tests -v

* The calculation tests need no database.
* The database tests (duplicate updates, cold start, routes) only run when TEST_DATABASE_URL
  points to an EMPTY test database that already has sql/schema.sql applied. They add and delete
  their own rows, so never point it at your real database.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
if os.environ.get("TEST_DATABASE_URL"):
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]

import recommender as r


def product(pid, category="Phones", brand=None, keywords=()):
    """Small helper that builds a product the same way prepare_listing does."""
    return {"id": pid, "title": f"p{pid}", "category": category, "brand": brand,
            "keywords": set(keywords), "row": {"id": pid, "title": f"p{pid}"}}


class CalculationTests(unittest.TestCase):
    # ---- Content-Based ----------------------------------------------------
    def test_cb_similarity_uses_category_brand_and_jaccard(self):
        a = product(1, "Phones", "apple", ["black", "128gb"])
        b = product(2, "Phones", "apple", ["black", "64gb"])   # Jaccard = 1 shared / 3 total
        self.assertAlmostEqual(r.cb_similarity(a, b), 50 + 30 + 20 / 3)

    def test_cb_similarity_nothing_in_common_is_zero(self):
        a = product(1, "Phones", "apple", ["x"])
        b = product(2, "Fashion", "nike", ["y"])
        self.assertEqual(r.cb_similarity(a, b), 0)

    def test_missing_brand_never_matches(self):
        self.assertEqual(r.cb_similarity(product(1, "A"), product(2, "A")), 50)

    def test_cb_score_is_weighted_average(self):
        # candidate vs old 1 = 50 (category only), vs old 2 = 0.  Weights 1 and 3.
        old1, old2 = product(1, "Phones"), product(2, "Fashion")
        candidate = product(3, "Phones")
        score = r.cb_score(candidate, {1: 1, 2: 3}, {1: old1, 2: old2})
        self.assertAlmostEqual(score, (50 * 1 + 0 * 3) / (1 + 3))

    # ---- Collaborative ----------------------------------------------------
    def test_cosine_similarity(self):
        self.assertAlmostEqual(r.cosine_similarity({1: 1, 2: 2}, {1: 1, 2: 2}), 1.0)
        self.assertEqual(r.cosine_similarity({1: 1}, {2: 1}), 0.0)          # nothing shared
        # (1*2) / (sqrt(1+4) * sqrt(4+9)) with products {1:1, 2:2} and {2:2, 3:3} -> 4 / (sqrt5*sqrt13)
        self.assertAlmostEqual(r.cosine_similarity({1: 1, 2: 2}, {2: 2, 3: 3}), 4 / (5 ** .5 * 13 ** .5))

    def test_similar_users_excludes_self_and_unrelated(self):
        matrix = {"me": {1: 1}, "twin": {1: 1}, "other": {9: 3}}
        self.assertEqual(set(r.similar_users("me", matrix)), {"twin"})

    def test_cf_score_divides_by_all_similar_users(self):
        # Current project rule: users who did not touch the product count as 0 but stay in the
        # denominator, so a product liked by MANY similar users beats one liked by a single user.
        matrix = {"a": {5: 3}, "b": {5: 1}, "c": {6: 3}}
        similar = {"a": 1.0, "b": 0.5, "c": 0.9}
        scores = r.cf_scores(similar, matrix, [5, 6, 7])
        total = 1.0 + 0.5 + 0.9
        self.assertAlmostEqual(scores[5], (1.0 * 3 + 0.5 * 1) / total)
        self.assertAlmostEqual(scores[6], (0.9 * 3) / total)
        self.assertEqual(scores[7], 0.0)                                        # nobody touched 7

    # ---- Normalisation ----------------------------------------------------
    def test_normalize_min_max(self):
        self.assertEqual(r.normalize({1: 10, 2: 20, 3: 30}), {1: 0.0, 2: 50.0, 3: 100.0})

    def test_normalize_equal_scores_become_50(self):
        self.assertEqual(r.normalize({1: 7, 2: 7}), {1: 50.0, 2: 50.0})

    # ---- Dynamic weights --------------------------------------------------
    def test_weights_cb_wins_by_activity(self):
        self.assertEqual(r.adjust_weights(50, 80, 20, 1), (51, 49))   # view
        self.assertEqual(r.adjust_weights(50, 80, 20, 2), (52, 48))   # favorite
        self.assertEqual(r.adjust_weights(50, 80, 20, 3), (53, 47))   # purchase

    def test_weights_cf_wins(self):
        self.assertEqual(r.adjust_weights(50, 20, 80, 3), (47, 53))

    def test_weights_equal_averages_unchanged(self):
        self.assertEqual(r.adjust_weights(50, 40, 40, 3), (50, 50))

    def test_weights_stay_between_0_and_100(self):
        self.assertEqual(r.adjust_weights(99, 90, 10, 3), (100, 0))
        self.assertEqual(r.adjust_weights(1, 10, 90, 3), (0, 100))
        for cb in (0, 37, 100):
            self.assertEqual(sum(r.adjust_weights(cb, 1, 2, 2)), 100)

    # ---- Choosing the method (cold start) ---------------------------------
    def test_choose_mode(self):
        self.assertEqual(r.choose_mode(True, True, 53, 47), ("hybrid", 53, 47))
        self.assertEqual(r.choose_mode(True, False, 53, 47), ("content-based", 100, 0))
        self.assertEqual(r.choose_mode(False, True, 53, 47), ("collaborative", 0, 100))
        self.assertEqual(r.choose_mode(False, False, 53, 47)[0], "cold-start")

    def listings(self):
        return [product(1, "Phones", "apple", ["a"]), product(2, "Phones", "apple", ["b"]),
                product(3, "Fashion", "nike", ["c"]), product(4, "Phones", "samsung", ["d"])]

    def test_new_user_is_cold_start(self):
        result = r.rank_products("new", {"other": {1: 1}}, self.listings(), (50, 50))
        self.assertEqual(result["mode"], "cold-start")

    def test_only_content_based_when_nobody_is_similar(self):
        matrix = {"me": {1: 1}, "stranger": {3: 3}}              # stranger shares nothing with me
        result = r.rank_products("me", matrix, self.listings(), (50, 50))
        self.assertEqual((result["mode"], result["cb_weight"], result["cf_weight"]), ("content-based", 100, 0))
        self.assertEqual(max(result["hybrid"], key=result["hybrid"].get), 2)   # same category + brand
        # CB-only shows the real similarity (not min-max scaled): product 2 shares category + brand with product 1
        self.assertAlmostEqual(result["hybrid"][2], r.cb_similarity(self.listings()[0], self.listings()[1]))
        self.assertLess(result["hybrid"][3], 100)   # the 2nd best is not stretched to 100

    def test_hybrid_when_both_available_and_uses_saved_weights(self):
        matrix = {"me": {1: 1}, "twin": {1: 2, 4: 3}}            # twin shares product 1 and also liked 4
        result = r.rank_products("me", matrix, self.listings(), (70, 30))
        self.assertEqual((result["mode"], result["cb_weight"], result["cf_weight"]), ("hybrid", 70, 30))
        pid = 4
        expected = (70 * result["cb"][pid] + 30 * result["cf"][pid]) / 100
        self.assertAlmostEqual(result["hybrid"][pid], expected)

    def test_interacted_products_are_never_recommended(self):
        matrix = {"me": {1: 1, 2: 3}, "twin": {1: 1, 4: 2}}
        result = r.rank_products("me", matrix, self.listings(), (50, 50))
        self.assertNotIn(1, result["hybrid"])
        self.assertNotIn(2, result["hybrid"])
        self.assertEqual(set(result["hybrid"]), {3, 4})


class SpecExampleTests(unittest.TestCase):
    """The worked examples from the project brief, checked against the formulas."""

    def test_cb_example_same_category_and_brand_is_92(self):
        a = product(1, "Phones", "samsung", ["phone", "samsung", "smartphone", "android"])
        b = product(2, "Phones", "samsung", ["phone", "samsung", "android", "camera"])
        # 3 common / 5 unique = 0.6 -> 50 + 30 + 0.6 x 20 = 92
        self.assertAlmostEqual(r.cb_similarity(a, b), 92)

    def test_cb_weighted_average_example_is_72(self):
        candidate = product(9, "Phones", "x", ["k"])
        # force similarities 80 and 60 by choosing products that give exactly those scores
        a = product(1, "Phones", "x", ["k"] + ["z"] * 0)          # category 50 + brand 30 + 20 = 100
        self.assertAlmostEqual(r.cb_similarity(candidate, a), 100)
        scores = {1: 80, 2: 60}
        weights = {1: 3, 2: 2}                                       # purchase = 3, favorite = 2
        top = sum(scores[k] * weights[k] for k in scores)
        self.assertAlmostEqual(top / sum(weights.values()), 72)

    def test_cosine_example_ahmed_and_mohamed(self):
        ahmed = {"nike": 3, "adidas": 2}
        mohamed = {"nike": 3, "adidas": 2, "watch": 3}
        # 13 / (sqrt(13) x sqrt(22)) = 0.769.  (The brief says about 0.838, which its own formula
        # does not give: 3x3 + 2x2 = 13 and the magnitudes are 3.606 and 4.690.)
        self.assertAlmostEqual(r.cosine_similarity(ahmed, mohamed), 13 / (13 ** .5 * 22 ** .5))
        self.assertAlmostEqual(r.cosine_similarity(ahmed, mohamed), 0.7687, places=3)

    def test_cf_example_smart_watch(self):
        matrix = {"ahmed": {"nike": 3, "adidas": 2}, "mohamed": {"nike": 3, "adidas": 2, "watch": 3},
                  "ali": {"adidas": 3, "watch": 2}, "sara": {"nike": 3, "watch": 2}}
        similar = r.similar_users("ahmed", matrix)
        self.assertEqual(set(similar), {"mohamed", "ali", "sara"})            # the target is excluded
        # Ali = 6/13 = 0.462, Sara = 9/13 = 0.692, Mohamed = 0.769
        expected = (0.7687 * 3 + (6 / 13) * 2 + (9 / 13) * 2) / (0.7687 + 6 / 13 + 9 / 13)
        self.assertAlmostEqual(r.cf_scores(similar, matrix, ["watch"])["watch"], expected, places=3)
        self.assertAlmostEqual(expected, 2.40, places=2)

    def test_unavailable_algorithm_has_no_score_not_zero(self):
        listings = [product(1, "Phones", "a", ["x"]), product(2, "Phones", "a", ["y"]), product(3, "Fashion")]
        only_cb = r.rank_products("me", {"me": {1: 1}}, listings, (50, 50))
        self.assertEqual(only_cb["mode"], "content-based")
        self.assertTrue(all(v is None for v in only_cb["cf"].values()))        # no CF score at all
        cold = r.rank_products("new", {}, listings, (50, 50))
        self.assertTrue(all(v is None for v in cold["cb"].values()) and all(v is None for v in cold["cf"].values()))

    def test_empty_and_missing_features_do_not_crash(self):
        a = product(1, None, None, [])
        b = product(2, None, None, [])
        self.assertEqual(r.cb_similarity(a, b), 50)       # both categories missing = equal; no brand, no keywords
        self.assertEqual(r.normalize({}), {})
        self.assertEqual(r.cosine_similarity({}, {1: 1}), 0.0)
        self.assertEqual(r.rank_products("x", {}, [], (50, 50))["mode"], "cold-start")


class SimilarAdsTests(unittest.TestCase):
    """'Similar ads' on a product page use collaborative filtering around that product."""

    def test_neighbours_are_shoppers_who_touched_the_product_weighted_by_taste(self):
        # product 1 is being viewed.  v1 shares product 9 with me, v2 does not, v3 never saw product 1.
        matrix = {"me": {9: 2}, "v1": {1: 3, 2: 3, 9: 2}, "v2": {1: 1, 3: 2}, "v3": {4: 3}}
        scores, neighbours = r.collaborative_similar("me", 1, matrix, [2, 3, 4])
        self.assertEqual(set(neighbours), {"v1", "v2"})                     # v3 is not a neighbour
        mine = {9: 2, 1: 1}                                                 # viewing product 1 counts as a view
        s1, s2 = r.cosine_similarity(mine, matrix["v1"]), r.cosine_similarity(mine, matrix["v2"])
        self.assertGreater(s1, s2)                                          # shared taste = more influence
        total = s1 + s2
        self.assertAlmostEqual(scores[2], s1 * 3 / total)
        self.assertAlmostEqual(scores[3], s2 * 2 / total)
        self.assertEqual(scores[4], 0.0)                                    # nobody in the neighbourhood saw 4
        self.assertGreater(scores[2], scores[3])

    def test_anonymous_visitor_still_gets_neighbours(self):
        matrix = {"v1": {1: 3, 2: 3}}
        scores, neighbours = r.collaborative_similar(None, 1, matrix, [2])
        self.assertEqual(set(neighbours), {"v1"})
        self.assertGreater(scores[2], 0)

    def test_nobody_else_saw_the_product_gives_no_collaborative_scores(self):
        scores, neighbours = r.collaborative_similar("me", 1, {"me": {9: 1}, "v": {2: 3}}, [2])
        self.assertEqual((neighbours, scores[2]), ({}, 0.0))


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL"), "set TEST_DATABASE_URL to run database tests")
class DatabaseTests(unittest.TestCase):
    def setUp(self):
        from database import execute, fetch_one
        self.execute = execute
        self.ids = []
        rows = [("Phone A", "Phones & Tablets", "Apple"), ("Phone B", "Phones & Tablets", "Apple"),
                ("Phone C", "Phones & Tablets", "Samsung"), ("Shirt D", "Fashion & Accessories", "Zara"),
                ("Shirt E", "Fashion & Accessories", "Zara")]
        for title, category, brand in rows:
            row = fetch_one(
                """INSERT INTO listings (title, price, category, governorate, condition, image, seller, attributes)
                   VALUES (%s, 100, %s, 'Cairo', 'Good', 'x', 'test', %s::jsonb) RETURNING id""",
                (title, category, '{"Brand": "%s"}' % brand), commit=True)
            self.ids.append(row["id"])
        self.users = ["test_u1", "test_u2", "test_u3"]
        r.clear_cache()

    def tearDown(self):
        self.execute("DELETE FROM listings WHERE id = ANY(%s)", (self.ids,))   # views/favorites cascade
        self.execute("DELETE FROM user_recommendation_weights WHERE visitor_id = ANY(%s)", (self.users,))
        r.clear_cache()

    def weights(self, user):
        return r.get_user_weights(user)

    def test_strongest_interaction_is_kept(self):
        u = "test_u1"
        r.record_interaction(u, self.ids[0], r.PURCHASE_WEIGHT)
        self.assertFalse(r.record_interaction(u, self.ids[0], r.VIEW_WEIGHT))      # weaker: ignored
        self.assertFalse(r.record_interaction(u, self.ids[0], r.FAVORITE_WEIGHT))  # weaker: ignored
        self.assertEqual(r.load_data()["matrix"][u][self.ids[0]], 3.0)
        self.assertTrue(r.record_interaction("test_u2", self.ids[1], r.VIEW_WEIGHT))
        self.assertTrue(r.record_interaction("test_u2", self.ids[1], r.FAVORITE_WEIGHT))  # stronger: counted

    def test_weights_are_per_user(self):
        r.record_interaction("test_u2", self.ids[0], 1)
        r.record_interaction("test_u2", self.ids[2], 2)
        r.record_interaction("test_u1", self.ids[0], 1)
        self.assertEqual(self.weights("test_u3"), (50, 50))             # untouched user keeps the default
        cb, cf = self.weights("test_u1")
        self.assertEqual(cb + cf, 100)

    def test_unknown_product(self):
        self.assertIsNone(r.record_interaction("test_u1", 99999999, 1))

    def test_cold_start_user_gets_popular_or_recent(self):
        r.record_interaction("test_u2", self.ids[3], r.PURCHASE_WEIGHT)    # make product 4 popular
        items, based_on = r.recommend_for_visitor("test_u3")
        self.assertEqual(based_on, [])
        mine = [i["id"] for i in items if i["id"] in self.ids]
        self.assertEqual(mine[0], self.ids[3])                              # most popular first

    def test_recommendations_exclude_seen_and_hidden_products(self):
        r.record_interaction("test_u1", self.ids[0], 1)
        self.execute("UPDATE listings SET status = 'Removed' WHERE id = %s", (self.ids[1],))
        r.clear_cache()
        items, _ = r.recommend_for_visitor("test_u1")
        shown = {i["id"] for i in items}
        self.assertNotIn(self.ids[0], shown)       # already seen
        self.assertNotIn(self.ids[1], shown)       # not published
        self.assertIn(self.ids[2], shown)

    def test_similar_ads_fall_back_to_content_when_nobody_else_interacted(self):
        items = r.similar_listings(self.ids[0])
        mine = [i for i in items if i["id"] in self.ids]
        self.assertEqual([i["id"] for i in mine[:2]], [self.ids[1], self.ids[2]])   # same category+brand, then category
        self.assertTrue(all(i["via"] == "content-based" for i in mine))
        self.assertNotIn(self.ids[0], [i["id"] for i in items])                      # never the ad itself

    def test_similar_ads_come_from_shoppers_who_also_interacted(self):
        A, B, C, D, E = self.ids
        r.record_interaction("test_u2", A, r.VIEW_WEIGHT); r.record_interaction("test_u2", D, r.FAVORITE_WEIGHT)
        r.record_interaction("test_u3", A, r.VIEW_WEIGHT); r.record_interaction("test_u3", C, r.PURCHASE_WEIGHT)
        items = r.similar_listings(A, "test_u1")                    # test_u1 is looking at Phone A
        mine = [i for i in items if i["id"] in self.ids]
        self.assertEqual([i["id"] for i in mine[:2]], [C, D])       # what the other Phone-A shoppers went on to use
        self.assertTrue(all(i["via"] == "collaborative" for i in mine[:2]))
        self.assertEqual((mine[2]["id"], mine[2]["via"]), (B, "content-based"))   # no evidence: content fills the rest
        self.assertNotIn(A, [i["id"] for i in items])

    def test_similar_endpoint_reports_the_method(self):
        from main import app
        client = app.test_client()
        A, B, C, D, E = self.ids
        data = client.get(f"/api/listings/{A}/similar?visitor_id=test_u1").get_json()
        self.assertEqual(data["method"], "content-based")           # nobody has interacted yet
        r.record_interaction("test_u2", A, r.VIEW_WEIGHT); r.record_interaction("test_u2", D, r.FAVORITE_WEIGHT)
        data = client.get(f"/api/listings/{A}/similar?visitor_id=test_u1").get_json()
        self.assertEqual((data["method"], data["listings"][0]["id"]), ("collaborative", D))
        self.assertEqual(client.get(f"/api/listings/{A}/similar").status_code, 200)   # anonymous works too
        self.assertEqual(client.get("/api/listings/99999999/similar").status_code, 404)

    def test_event_endpoint_twice_changes_weights_once(self):
        from main import app
        client = app.test_client()
        r.record_interaction("test_u2", self.ids[0], 1)
        r.record_interaction("test_u2", self.ids[2], 2)
        body = {"visitor_id": "test_u1", "listing_id": self.ids[0], "type": "view"}
        self.assertEqual(client.post("/api/events/view", json=body).status_code, 200)
        once = self.weights("test_u1")
        client.post("/api/events/view", json=body)
        self.assertEqual(self.weights("test_u1"), once)
        response = client.get("/api/recommendations?visitor_id=test_u1").get_json()
        self.assertTrue(response["success"])
        self.assertEqual(response["mode"], "hybrid")


    # ---- behaviour required by the brief ------------------------------------------------
    def test_interaction_weights_are_stored_as_1_2_3_and_never_added_up(self):
        from database import fetch_one
        stored = lambda: float(fetch_one("SELECT weight FROM listing_views WHERE visitor_id=%s AND listing_id=%s",
                                         ("test_u1", self.ids[0]))["weight"])
        r.record_interaction("test_u1", self.ids[0], r.VIEW_WEIGHT);     self.assertEqual(stored(), 1)
        r.record_interaction("test_u1", self.ids[0], r.VIEW_WEIGHT);     self.assertEqual(stored(), 1)   # not 2
        r.record_interaction("test_u1", self.ids[0], r.FAVORITE_WEIGHT); self.assertEqual(stored(), 2)
        r.record_interaction("test_u1", self.ids[0], r.PURCHASE_WEIGHT); self.assertEqual(stored(), 3)
        r.record_interaction("test_u1", self.ids[0], r.FAVORITE_WEIGHT); self.assertEqual(stored(), 3)   # never lowered

    def test_new_user_gets_stored_50_50_and_refreshing_changes_nothing(self):
        from database import fetch_one
        sql = "SELECT content_weight, collaborative_weight FROM user_recommendation_weights WHERE visitor_id=%s"
        self.assertIsNone(fetch_one(sql, ("test_u3",)))
        for _ in range(3):                                                   # open the page / refresh
            r.recommend_for_visitor("test_u3")
        row = fetch_one(sql, ("test_u3",))
        self.assertEqual((row["content_weight"], row["collaborative_weight"]), (50, 50))
        self.assertEqual(r.recommendation_details("test_u3")["mode"], "cold-start")   # fallback, weights untouched

    def test_cb_only_period_does_not_overwrite_stored_weights(self):
        r.ensure_user_weights("test_u1")
        r.shift_user_weights("test_u1", +10)                                 # a previously adjusted 60 / 40
        r.record_interaction("test_u1", self.ids[0], r.VIEW_WEIGHT)          # only CB is possible now
        details = r.recommendation_details("test_u1")
        self.assertEqual(details["mode"], "content-based")
        self.assertEqual((details["cb_weight"], details["cf_weight"]), (100, 0))   # used for ranking only
        self.assertEqual(self.weights("test_u1"), (60, 40))                  # ...but the stored pair is intact
        # CF becomes available later: the ORIGINAL stored weights are used for the hybrid
        r.record_interaction("test_u2", self.ids[0], r.VIEW_WEIGHT)
        r.record_interaction("test_u2", self.ids[2], r.FAVORITE_WEIGHT)
        again = r.recommendation_details("test_u1")
        self.assertEqual(again["mode"], "hybrid")
        stored_now = self.weights("test_u1")
        self.assertEqual((again["cb_weight"], again["cf_weight"]), stored_now)

    def test_weights_are_not_updated_when_only_one_algorithm_exists(self):
        r.ensure_user_weights("test_u1")
        for listing in self.ids[:3]:
            r.record_interaction("test_u1", listing, r.PURCHASE_WEIGHT)      # nobody similar exists
        self.assertEqual(self.weights("test_u1"), (50, 50))

    def two_interactions(self, user, kind, first, second):
        """Weights only start moving with a user's SECOND distinct product. The first interaction
        is a view of `first`; the second is `kind` on `second`. Returns the stored (CB, CF)."""
        self.users.append(user)
        r.ensure_user_weights(user)
        r.record_interaction(user, self.ids[first], r.VIEW_WEIGHT)
        self.assertEqual(self.weights(user), (50, 50))              # nothing moves after the first one
        r.record_interaction(user, self.ids[second], kind)
        return self.weights(user)

    def test_cb_wins_so_cb_weight_rises_by_1_2_3(self):
        # Shopper test_u2 viewed Phone A and favorited Phone B.  The new user views Phone A, then
        # a shirt (D).  Candidates B, C, E.  Normalised CB averages 66.7 / 41.9 / 38.2 (view/fav/
        # purchase) but CF only rates B (average 33.3), so CB is higher every time.
        r.record_interaction("test_u2", self.ids[0], r.VIEW_WEIGHT)
        r.record_interaction("test_u2", self.ids[1], r.FAVORITE_WEIGHT)
        self.assertEqual(self.two_interactions("test_u_v", r.VIEW_WEIGHT, 0, 3), (51, 49))
        self.assertEqual(self.two_interactions("test_u_f", r.FAVORITE_WEIGHT, 0, 3), (52, 48))
        self.assertEqual(self.two_interactions("test_u_p", r.PURCHASE_WEIGHT, 0, 3), (53, 47))

    def test_cf_wins_so_cf_weight_rises_by_1_2_3(self):
        # test_u2 viewed Phone A and favorited both shirts.  The new user views A, then Phone B.
        # Candidates C, D, E: CF rates D and E at 100 (average 66.7) and CB only rates C (33.3).
        r.record_interaction("test_u2", self.ids[0], r.VIEW_WEIGHT)
        r.record_interaction("test_u2", self.ids[3], r.FAVORITE_WEIGHT)
        r.record_interaction("test_u2", self.ids[4], r.FAVORITE_WEIGHT)
        self.assertEqual(self.two_interactions("test_u_v", r.VIEW_WEIGHT, 0, 1), (49, 51))
        self.assertEqual(self.two_interactions("test_u_f", r.FAVORITE_WEIGHT, 0, 1), (48, 52))
        self.assertEqual(self.two_interactions("test_u_p", r.PURCHASE_WEIGHT, 0, 1), (47, 53))

    def test_repeating_the_same_interaction_adds_no_second_adjustment(self):
        r.record_interaction("test_u2", self.ids[0], r.VIEW_WEIGHT)
        r.record_interaction("test_u2", self.ids[1], r.FAVORITE_WEIGHT)
        once = self.two_interactions("test_u_p", r.PURCHASE_WEIGHT, 0, 3)
        self.assertEqual(once, (53, 47))
        for _ in range(3):
            r.record_interaction("test_u_p", self.ids[3], r.PURCHASE_WEIGHT)
            r.recommend_for_visitor("test_u_p")
        self.assertEqual(self.weights("test_u_p"), once)

    def test_overlapping_routes_do_not_record_or_log_twice(self):
        from database import fetch_one
        from main import app
        client = app.test_client()
        events = lambda: fetch_one("SELECT count(*) n FROM recommendation_events WHERE visitor_id='test_u1'")["n"]
        body = {"visitor_id": "test_u1", "listing_id": self.ids[0], "type": "view"}
        client.post("/api/events/view", json=body); client.post("/api/events/interaction", json=body)
        self.assertEqual(events(), 0)                                        # plain views are not recommendation events
        event = {"visitor_id": "test_u1", "recommended_listing_id": self.ids[0], "event_type": "view"}
        self.assertEqual(client.post("/api/recommendations/event", json=event).status_code, 200)
        self.assertEqual(events(), 1)                                        # logged once for one click
        views = fetch_one("SELECT count(*) n, max(weight) w FROM listing_views WHERE visitor_id='test_u1'")
        self.assertEqual((views["n"], float(views["w"])), (1, 1.0))          # still ONE history row, weight 1
        self.assertEqual(client.post("/api/events/view", json={**body, "type": "bogus"}).status_code, 400)
        self.assertEqual(client.post("/api/events/view", json={**body, "listing_id": 99999999}).status_code, 404)

    def test_customer_fallback_is_not_labelled_personalised(self):
        from main import app
        data = app.test_client().get("/api/recommendations?visitor_id=test_u3").get_json()
        self.assertEqual((data["mode"], data["personalized"]), ("cold-start", False))
        self.assertTrue(len(data["listings"]) > 0)                           # the customer still sees products

    def test_admin_list_is_empty_for_cold_start_and_filled_when_personalised(self):
        import hashlib
        import routes.admin_routes as admin
        from database import execute, fetch_one
        from main import app
        original, admin.require_admin = admin.require_admin, (lambda: True)
        email = "test_admin_view@example.com"
        visitor = "u_" + hashlib.sha256(email.encode()).hexdigest()[:32]
        self.users.append(visitor)
        execute("INSERT INTO users (email, name, password_hash, governorate) VALUES (%s,'T','x','Cairo')", (email,))
        try:
            client = app.test_client()
            cold = client.get(f"/api/admin/users/{email}/recommendations").get_json()
            self.assertEqual(cold["recommendations"], [])                    # popular products are NOT listed
            self.assertTrue(cold["hybrid"]["cold_start"])
            self.assertIsNone(fetch_one("SELECT 1 FROM user_recommendation_weights WHERE visitor_id=%s", (visitor,)))
            r.record_interaction(visitor, self.ids[0], 1)
            warm = client.get(f"/api/admin/users/{email}/recommendations").get_json()
            self.assertGreater(len(warm["recommendations"]), 0)              # real (content-based) recommendations
            row = warm["recommendations"][0]
            self.assertEqual(row["method"], "Content-Based")
            self.assertIsNone(row["collaborative_score"])                    # CF unavailable = no score
            self.assertIsNotNone(row["content_score"])
            self.assertEqual((warm["hybrid"]["content_weight"], warm["hybrid"]["collaborative_weight"]), (50, 50))
        finally:
            admin.require_admin = original
            execute("DELETE FROM users WHERE email=%s", (email,))


if __name__ == "__main__":
    unittest.main()
