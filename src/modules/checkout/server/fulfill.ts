import type { Payload } from "payload";
import type Stripe from "stripe";

// Only the signed Connect event supplies the session and account IDs.
export async function fulfillCheckout(
    db: Payload, stripe: Stripe, sessionId: string, account: string,
) {
    const options = { stripeAccount: account };
    const session = await stripe.checkout.sessions.retrieve(sessionId, {}, options);
    if (session.mode !== "payment" || session.payment_status !== "paid") return;

    const userId = session.metadata?.userId;
    if (!userId) throw new Error("Missing buyer");
    const user = await db.findByID({ collection: "users", id: userId, depth: 0 });
    if (!user) throw new Error("Unknown buyer");

    // Stripe's embedded line_items can be truncated. Iterate all pages.
    const items = stripe.checkout.sessions.listLineItems(sessionId, {
        expand: ["data.price.product"], limit: 100,
    }, options);
    let count = 0;
    for await (const item of items) {
        const product = item.price?.product;
        if (!product || typeof product === "string" || product.deleted ||
            !product.metadata.id || product.metadata.stripeAccountId !== account ||
            item.quantity !== 1 || item.currency !== "inr" ||
            item.amount_total !== Math.round(Number(product.metadata.price) * 100)) {
            throw new Error("Invalid checkout item");
        }
        const productId = product.metadata.id;
        const listing = await db.findByID({
            collection: "products", id: productId, depth: 1, select: { tenant: true },
        });
        if (!listing?.tenant || typeof listing.tenant === "string" ||
            listing.tenant.stripeAccountId !== account) {
            throw new Error("Checkout seller mismatch");
        }
        count++;
        const hasOrder = async () => (await db.count({
            collection: "orders",
            where: {
                stripeCheckoutSessionId: { equals: sessionId },
                product: { equals: productId },
                user: { equals: user.id },
                stripeAccountId: { equals: account },
            },
        })).totalDocs > 0;
        if (await hasOrder()) continue;
        try {
            await db.create({
                collection: "orders",
                data: {
                    stripeCheckoutSessionId: sessionId, stripeAccountId: account,
                    user: user.id, product: productId, name: product.name,
                },
            });
        } catch (error) {
            // The unique session/product index arbitrates concurrent deliveries.
            // A genuine failure must reach Stripe so the remaining items retry.
            if (!(await hasOrder())) throw error;
        }
    }
    if (!count) throw new Error("Missing line items");
}
