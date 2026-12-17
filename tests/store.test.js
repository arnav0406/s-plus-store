import { beforeEach, expect, mock, test } from "bun:test";
import Stripe from "stripe";

const key = "whsec_local_test";
process.env.STRIPE_WEBHOOK_SECRET = key;
const stripe = new Stripe("sk_test_local");
const db = {};
mock.module("payload", () => ({ getPayload: async () => db, APIError: class extends Error {} }));
mock.module("@payload-config", () => ({ default: {} }));
mock.module("@/lib/stripe", () => ({ stripe }));
mock.module("next/headers", () => ({ headers: async () => new Headers() }));

const { POST } = await import("../src/app/api/stripe/webhooks/route");
const { checkoutRouter } = await import("../src/modules/checkout/server/procedure");
const { reviewsRouter } = await import("../src/modules/reviews/server/procedures");
const { libraryRouter } = await import("../src/modules/library/server/procedure");
const checkout = checkoutRouter.createCaller({});
const reviews = reviewsRouter.createCaller({});
const library = libraryRouter.createCaller({});
const orders = new Map();
let status, seller;
const session = { id: "cs_test", metadata: { userId: "buyer" }, mode: "payment" };

beforeEach(() => {
    orders.clear();
    status = "paid";
    seller = "acct_test";
    stripe.checkout.sessions.retrieve = async () => ({ ...session, payment_status: status });
    stripe.checkout.sessions.listLineItems = async function* () {
        for (const id of ["one", "two"]) {
            const metadata = { stripeAccountId: "acct_test", id, price: "10" };
            yield { price: { product: { name: id, metadata } }, currency: "inr", amount_total: 1000, quantity: 1 };
        }
    };
    db.auth = async () => ({ user: { id: "buyer" } });
    db.findByID = async ({ id }) => ({ id, tenant: { stripeAccountId: seller }, content: "paid" });
    db.count = async ({ where }) => ({ totalDocs: orders.has(where.product.equals) ? 1 : 0 });
    db.find = async () => ({ docs: [], totalDocs: 0 });
    db.create = async ({ data }) => {
        if (orders.has(data.product)) throw new Error("duplicate");
        orders.set(data.product, data);
        return data;
    };
});

async function deliver(type = "checkout.session.completed", secret = key) {
    const payload = JSON.stringify({ id: "evt_test", type, account: "acct_test", data: { object: session } });
    const signature = await stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
    const response = await POST(new Request("http://localhost/api/stripe/webhooks", {
        method: "POST", body: payload, headers: { "stripe-signature": signature },
    }));
    return response.status;
}

test("invalid signature cannot fulfill", async () => {
    expect(await deliver(undefined, "wrong")).toBe(400);
    expect(orders.size).toBe(0);
});

test("delayed payment grants access only after payment", async () => {
    status = "unpaid";
    expect(await deliver()).toBe(200);
    expect(orders.size).toBe(0);
    status = "paid";
    expect(await deliver("checkout.session.async_payment_succeeded")).toBe(200);
    expect(orders.size).toBe(2);
});

test("parallel and repeated deliveries yield one order per product", async () => {
    expect(await Promise.all([deliver(), deliver()])).toEqual([200, 200]);
    expect(await deliver()).toBe(200);
    expect(orders.size).toBe(2);
    expect(orders.get("one").user).toBe("buyer");
});

test("partial failure returns 500 and retry finishes the cart", async () => {
    const create = db.create;
    db.create = async (args) => {
        if (args.data.product === "two") throw new Error("offline");
        return create(args);
    };
    expect(await deliver()).toBe(500);
    expect(orders.size).toBe(1);
    db.create = create;
    expect(await deliver()).toBe(200);
    expect(orders.size).toBe(2);
});

test("another seller cannot fulfill this product", async () => {
    seller = "other";
    expect(await deliver()).toBe(500);
    expect(orders.size).toBe(0);
});

test("cart projects only display fields", async () => {
    db.find = async () => ({ totalDocs: 1, docs: [{
        id: "one", content: "paid", price: 10, name: "item",
        tenant: { slug: "seller", name: "Seller", stripeAccountId: "private" },
    }] });
    const cart = await checkout.getProducts({ ids: ["one"] });
    expect(cart.docs[0]).toEqual({
        id: "one", price: 10, name: "item", image: { url: undefined },
        tenant: { slug: "seller", name: "Seller" },
    });
});

test("nonbuyers cannot review or read purchased content", async () => {
    await expect(reviews.create({ productId: "one", rating: 5, description: "great" }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(library.getOne({ productId: "one" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("guest checkout requires login", async () => {
    db.auth = async () => ({ user: null });
    await expect(checkout.purchase({ productIds: ["one"], tenantSlug: "seller" }))
        .rejects.toMatchObject({ code: "UNAUTHORIZED" });
});

test("checkout uses server prices and the connected account, then unlocks the library", async () => {
    const listing = { id: "one", name: "Book", price: 19.99 };
    const store = { stripeAccountId: seller, stripeDetailsSubmitted: true };
    db.find = async ({ collection, where }) => {
        if (collection === "products") return { docs: [listing], totalDocs: 1 };
        if (collection === "tenants") return { docs: [store] };
        const [product, user] = where.and;
        const order = orders.get(product.product.equals);
        return { docs: order?.user === user.user.equals ? [order] : [] };
    };
    let params;
    stripe.checkout.sessions.create = async (data, options) => {
        expect(options.stripeAccount).toBe(seller);
        params = data;
        return { url: "https://checkout.example.test" };
    };
    await checkout.purchase({ productIds: ["one"], tenantSlug: "seller" });
    expect(params.metadata.userId).toBe("buyer");
    expect(params.payment_intent_data.application_fee_amount).toBe(200);
    expect(params.line_items[0].price_data.unit_amount).toBe(1999);
    stripe.checkout.sessions.listLineItems = async function* () {
        for (const { price_data, quantity } of params.line_items) {
            yield { quantity, currency: price_data.currency, amount_total: price_data.unit_amount,
                price: { product: price_data.product_data } };
        }
    };
    expect(await deliver()).toBe(200);
    expect((await library.getOne({ productId: "one" })).content).toBe("paid");
    db.auth = async () => ({ user: { id: "another" } });
    await expect(library.getOne({ productId: "one" })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("wrong item amount does not grant access", async () => {
    const items = stripe.checkout.sessions.listLineItems;
    stripe.checkout.sessions.listLineItems = async function* () {
        for await (const item of items()) yield { ...item, amount_total: 1 };
    };
    expect(await deliver()).toBe(500);
    expect(orders.size).toBe(0);
});

const { Products } = await import("../src/collections/Products");
const { Tenants } = await import("../src/collections/Tenants");

test("seller access is restricted to assigned stores", async () => {
    const req = { user: { roles: ["user"], tenants: [{ tenant: "mine" }] } };
    expect(Products.access.read({ req })).toEqual({ tenant: { in: ["mine"] } });
    expect(Tenants.access.update({ req })).toEqual({ id: { in: ["mine"] } });
    expect(Products.access.read({ req: { user: null } })).toBe(false);
    const guard = Products.hooks.beforeChange[0];
    await expect(guard({ req, data: { tenant: "theirs" }, operation: "create" }))
        .rejects.toThrow("Invalid store");
    await expect(guard({ req, data: { tenant: "theirs" }, originalDoc: { tenant: "mine" }, operation: "update" }))
        .rejects.toThrow("Invalid store");
});

test("only a verified store can publish a new product", async () => {
    const guard = Products.hooks.beforeChange[0];
    const data = { tenant: "mine" };
    const req = { user: { roles: ["user"], tenants: [{ tenant: { id: "mine" } }] }, payload: db };
    db.findByID = async () => ({ stripeDetailsSubmitted: false });
    await expect(guard({ req, data, operation: "create" })).rejects.toThrow("Verify your store first");
    db.findByID = async () => ({ stripeDetailsSubmitted: true });
    expect(await guard({ req, data, operation: "create" })).toEqual(data);
});

test("return page waits for orders belonging to this buyer and session", async () => {
    db.count = async ({ collection, where }) => {
        expect(collection).toBe("orders");
        expect(where.user.equals).toBe("buyer");
        return { totalDocs: where.stripeCheckoutSessionId.equals === "cs_paid" ? 2 : 0 };
    };
    expect(await checkout.fulfillment({ sessionId: "cs_pending" })).toBe(0);
    expect(await checkout.fulfillment({ sessionId: "cs_paid" })).toBe(2);
});
