import { isSuperAdmin } from "@/lib/access";
import { APIError } from "payload";
import type { CollectionConfig } from "payload";

export const Products: CollectionConfig = {
    slug: "products",
    access: {
        read: ({ req }) => {
            if (isSuperAdmin(req.user)) return true;
            const ids = req.user?.tenants?.map(({ tenant }) =>
                typeof tenant === "string" ? tenant : tenant.id);
            return ids?.length ? { tenant: { in: ids } } : false;
        },
        create: ({ req }) => isSuperAdmin(req.user) || Boolean(req.user?.tenants?.length),
        delete: ({ req }) => isSuperAdmin(req.user),
    },
    hooks: {
        beforeChange: [async ({ req, data, originalDoc, operation }) => {
            // Trusted local seed scripts run without a request user.
            if (!req.user || isSuperAdmin(req.user)) return data;
            const tenant = data.tenant ?? originalDoc?.tenant;
            const id = typeof tenant === "string" ? tenant : tenant?.id;
            const belongs = req.user.tenants?.some(({ tenant }) =>
                (typeof tenant === "string" ? tenant : tenant.id) === id);
            if (!id || !belongs) throw new APIError("Invalid store", 403);
            if (operation === "create") {
                const store = await req.payload.findByID({
                    collection: "tenants", id, depth: 0, req,
                });
                if (!store.stripeDetailsSubmitted) throw new APIError("Verify your store first", 403);
            }
            return data;
        }],
    },
    admin: {
        useAsTitle: "name",
        description: "You must verify your account before creating products",
    },
    fields: [
        {
            name: "name",
            type: "text",
            required: true,
        },
        {
            name: "description",
            type: "richText",
        },
        {
            name: "price",
            min: 0.01,
            type: "number",
            required: true,
            admin: {
                description: "Price in INR"
            }
        },
        {
            name: "category",
            type: "relationship",
            relationTo: "categories",
            hasMany: false,
        },
        {
            name: "tags",
            type: "relationship",
            relationTo: "tags",
            hasMany: true,
        },
        {
            name: "image",
            type: "upload",
            relationTo: "media",
        },
        {
            name: "cover",
            type: "upload",
            relationTo: "media",
        },

        {
            name: "refundPolicy",
            type: "select",
            options: ["30-day", "14-day", "7-day", "3-day", "1-day", "no-refunds"],
            defaultValue: "30-day",
        },
        {
            name: "content",
            type: "richText",
            admin: {
                description:
                    "Protected content only visible to customers after purchase. Add product documentation, downloadable files, getting started guides, and bonus materials. Supports Markdown formatting"
            },
        },
        {
            name: "isPrivate",
            label: "Private",
            defaultValue: false,
            type: "checkbox",
            admin: {
                description: "If checked, this product will not be shown on the public storefront"
            },
        },
        {
            name: "isArchived",
            label: "Archive",
            defaultValue: false,
            type: "checkbox",
            admin: {
                description: "If checked, this product will be archived"
            },
        },


    ],
}