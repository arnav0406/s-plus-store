import type { Stripe } from "stripe";
import { getPayload } from "payload";
import config from "@payload-config";
import { NextResponse } from "next/server";

import { stripe } from "@/lib/stripe";
import { fulfillCheckout } from "@/modules/checkout/server/fulfill";

export async function POST(req: Request) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    const signature = req.headers.get("stripe-signature");
    if (!secret) return NextResponse.json({ message: "Webhook unavailable" }, { status: 500 });
    if (!signature) return NextResponse.json({ message: "Missing signature" }, { status: 400 });

    let event: Stripe.Event;
    try {
        event = await stripe.webhooks.constructEventAsync(await req.text(), signature, secret);
    } catch {
        return NextResponse.json({ message: "Invalid signature" }, { status: 400 });
    }

    try {
        switch (event.type) {
            case "checkout.session.completed":
            case "checkout.session.async_payment_succeeded": {
                // This marketplace uses direct charges on connected accounts.
                if (!event.account || !event.data.object.metadata?.userId) break;
                const db = await getPayload({ config });
                await fulfillCheckout(db, stripe, event.data.object.id, event.account);
                break;
            }
            case "account.updated": {
                const account = event.data.object;
                const db = await getPayload({ config });
                await db.update({
                    collection: "tenants",
                    where: { stripeAccountId: { equals: account.id } },
                    data: { stripeDetailsSubmitted: account.details_submitted },
                });
                break;
            }
        }
    } catch (error) {
        console.error("Webhook failed", event.id, error instanceof Error ? error.name : "Unknown");
        return NextResponse.json({ message: "Webhook handler failed" }, { status: 500 });
    }
    return NextResponse.json({ message: "Received" });
}
