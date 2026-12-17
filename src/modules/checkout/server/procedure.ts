import { Media, Tenant } from "@/payload-types";
import { baseProcedure, createTRPCRouter, protectedProcedure } from "@/trpc/init";
import { TRPCError } from "@trpc/server";
import Stripe from "stripe";

import z from "zod";
import { CheckoutMetadata, ProductMetadata } from "../types";
import { stripe } from "@/lib/stripe";
import { PLATFORM_FEE_PERCENTAGE } from "@/constants";
import { generateTenantURL } from "@/lib/utils";

export const checkoutRouter = createTRPCRouter({

    verify: protectedProcedure
        .mutation(async ({ ctx }) => {
            const user = await ctx.db.findByID({
                collection: "users",
                id: ctx.session.user.id,
                depth: 0, // user.tenants[0].tenant is going to be a string (tenant ID)
            });

            if (!user) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "User not found",
                });
            }

            const tenantId = user.tenants?.[0]?.tenant as string; // This is an id because of depth: 0
            const tenant = await ctx.db.findByID({
                collection: "tenants",
                id: tenantId,
            });

            if (!tenant) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Tenant not found",
                });
            }

            const accountLink = await stripe.v2.core.accountLinks.create({
                account: tenant.stripeAccountId,
                use_case: {
                    type: "account_onboarding",
                    account_onboarding: {
                        configurations: ["merchant"],
                        refresh_url: `${process.env.NEXT_PUBLIC_APP_URL!}/admin`,
                        return_url: `${process.env.NEXT_PUBLIC_APP_URL!}/admin`,
                    },
                },
            });


            if (!accountLink.url) {
                throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Failed to create verification link",
                });
            }

            return { url: accountLink.url };
        }),

    purchase: protectedProcedure
        .input(
            z.object({
                productIds: z.array(z.string()).min(1).max(100),
                tenantSlug: z.string().min(1),
            })
        )
        .mutation(async ({ ctx, input }) => {
            const products = await ctx.db.find({
                collection: "products",
                depth: 0,
                limit: input.productIds.length,
                where: {
                    and: [
                        {
                            id: {
                                in: input.productIds,
                            }
                        },
                        {
                            "tenant.slug": {
                                equals: input.tenantSlug
                            }
                        },
                        {
                            isArchived: {
                                not_equals: true,
                            }
                        }
                    ]
                }
            })

            if (products.docs.length !== input.productIds.length) {
                throw new TRPCError({ code: "NOT_FOUND", message: "Products not found" });
            }

            const tenantsData = await ctx.db.find({
                collection: "tenants",
                limit: 1,
                pagination: false,
                where: {
                    slug: {
                        equals: input.tenantSlug,
                    },
                },
            });

            const tenant = tenantsData.docs[0];

            if (!tenant) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Tenant not found",
                })
            }
            if (!tenant.stripeDetailsSubmitted) {
                throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "Tenant not allowed to sell products",
                })
            }

            if (products.docs.some(({ price }) => !Number.isFinite(price) || price < 0.01)) {
                throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid product price" });
            }
            const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] =
                products.docs.map((product) => ({
                    quantity: 1,
                    price_data: {
                        unit_amount: Math.round(product.price * 100),
                        currency: "inr",
                        product_data: {
                            name: product.name,
                            metadata: {
                                stripeAccountId: tenant.stripeAccountId,
                                id: product.id,
                                name: product.name,
                                price: String(product.price),
                            } as ProductMetadata
                        }
                    }
                }));

            const totalAmount = products.docs.reduce(
                (acc, item) => acc + Math.round(item.price * 100),
                0
            );
            const platformFeeAmount = Math.round(
                totalAmount * (PLATFORM_FEE_PERCENTAGE / 100)
            );

            const domain = generateTenantURL(input.tenantSlug);

            const checkout = await stripe.checkout.sessions.create({
                customer_email: ctx.session.user.email,
                success_url: `${domain}/checkout?success=true&session_id={CHECKOUT_SESSION_ID}&items=${lineItems.length}`,
                cancel_url: `${domain}/checkout?cancel=true`,
                mode: "payment",
                line_items: lineItems,
                invoice_creation: {
                    enabled: true,
                },
                metadata: {
                    userId: ctx.session.user.id,
                } as CheckoutMetadata,
                payment_intent_data: {
                    application_fee_amount: platformFeeAmount,
                }
            }, {
                stripeAccount: tenant.stripeAccountId,
            });
            if (!checkout.url) {
                throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to create checkout session" });
            }

            return { url: checkout.url };

        })
    ,
    fulfillment: protectedProcedure
        .input(z.object({ sessionId: z.string().min(1).max(255) }))
        .query(async ({ ctx, input }) => {
            const { totalDocs } = await ctx.db.count({
                collection: "orders",
                where: {
                    stripeCheckoutSessionId: { equals: input.sessionId },
                    user: { equals: ctx.session.user.id },
                },
            });
            return totalDocs;
        }),
    getProducts: baseProcedure
        .input(
            z.object({
                ids: z.array(z.string()).max(100)
            }),
        )
        .query(async ({ ctx, input }) => {


            const data = await ctx.db.find({
                collection: "products",
                depth: 1,
                limit: input.ids.length || 1,
                select: { name: true, price: true, image: true, tenant: true },
                where: {
                    and: [
                        {
                            id: {
                                in: input.ids,
                            },
                        },
                        {
                            isArchived: {
                                not_equals: true,
                            }
                        },
                    ],
                },
            });
            if (data.docs.length !== input.ids.length) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Products not found",
                });
            }

            const totalPrice = data.docs.reduce((acc, product) => {
                const price = Number(product.price);
                return acc + (isNaN(price) ? 0 : price);
            }, 0)

            return {
                ...data,
                totalPrice: totalPrice,
                docs: data.docs.map(({ id, name, price, image, tenant }) => {
                    const seller = tenant as Tenant;
                    return {
                        id, name, price,
                        image: { url: (image as Media | null)?.url },
                        tenant: { slug: seller.slug, name: seller.name },
                    };
                })
            }
        }),
});
