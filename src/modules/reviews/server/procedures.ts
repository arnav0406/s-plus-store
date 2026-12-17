import z from "zod";
import { TRPCError } from "@trpc/server";

import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

import type { Payload } from "payload";

async function requirePurchase(db: Payload, user: string, product: string) {
    const { totalDocs } = await db.count({
        collection: "orders",
        where: { user: { equals: user }, product: { equals: product } },
    });
    if (!totalDocs) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Purchase required to review this product" });
    }
}

export const reviewsRouter = createTRPCRouter({
    getOne: protectedProcedure
        .input(
            z.object({
                productId: z.string(),
            }),
        )
        .query(async ({ ctx, input }) => {
            const product = await ctx.db.findByID({
                collection: "products",
                id: input.productId,
            });

            if (!product) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Product not found",
                });
            }

            const reviewsData = await ctx.db.find({
                collection: "reviews",
                depth: 0,
                limit: 1,
                where: {
                    and: [
                        {
                            product: {
                                equals: product.id,
                            }
                        },
                        {
                            user: {
                                equals: ctx.session.user.id,
                            },
                        },
                    ],
                },
            });

            const review = reviewsData.docs[0];

            if (!review) {
                return null;
            }

            return review;
        }),
    create: protectedProcedure
        .input(
            z.object({
                productId: z.string(),
                rating: z.number().int().min(1, { message: "Rating is required" }).max(5),
                description: z.string().trim().max(5000).min(1, { message: "Description is required" }),
            })
        )
        .mutation(async ({ input, ctx }) => {
            const product = await ctx.db.findByID({
                collection: "products",
                id: input.productId,
            });

            if (!product) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Product not found",
                });
            }

            await requirePurchase(ctx.db, ctx.session.user.id, product.id);
            const existingReviewsData = await ctx.db.find({
                collection: "reviews",
                depth: 0,
                where: {
                    and: [
                        {
                            product: { equals: input.productId }
                        },
                        {
                            user: { equals: ctx.session.user.id }
                        },
                    ],
                },
            });

            if (existingReviewsData.totalDocs > 0) {
                throw new TRPCError({
                    code: "BAD_REQUEST",
                    message: "You have already reviewed this product",
                });
            }

            const review = await ctx.db.create({
                collection: "reviews",
                depth: 0,
                data: {
                    user: ctx.session.user.id,
                    product: product.id,
                    rating: input.rating,
                    description: input.description,
                },
            });

            return review;
        }),
    update: protectedProcedure
        .input(
            z.object({
                reviewId: z.string(),
                rating: z.number().int().min(1, { message: "Rating is required" }).max(5),
                description: z.string().trim().max(5000).min(1, { message: "Description is required" }),
            })
        )
        .mutation(async ({ input, ctx }) => {
            const existingReview = await ctx.db.findByID({
                collection: "reviews",
                depth: 0,
                id: input.reviewId,
            });

            if (!existingReview) {
                throw new TRPCError({
                    code: "NOT_FOUND",
                    message: "Review not found",
                });
            }

            if (existingReview.user !== ctx.session.user.id) {
                throw new TRPCError({
                    code: "FORBIDDEN",
                    message: "You are not allowed to update this review",
                });
            }

            await requirePurchase(ctx.db, ctx.session.user.id, typeof existingReview.product === "string"
                ? existingReview.product : existingReview.product.id);
            const updatedReview = await ctx.db.update({
                collection: "reviews",
                depth: 0,
                id: input.reviewId,
                data: {
                    rating: input.rating,
                    description: input.description,
                },
            });

            return updatedReview;
        }),
});