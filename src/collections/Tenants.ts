import type { CollectionConfig } from 'payload';

import { isSuperAdmin } from '@/lib/access';

export const Tenants: CollectionConfig = {
    slug: 'tenants',
    access: {
        update: ({ req }) => {
            if (isSuperAdmin(req.user)) return true;
            const ids = req.user?.tenants?.map(({ tenant }) =>
                typeof tenant === "string" ? tenant : tenant.id);
            return ids?.length ? { id: { in: ids } } : false;
        },
        create: ({ req }) => isSuperAdmin(req.user),
        delete: ({ req }) => isSuperAdmin(req.user),
    },
    admin: {
        useAsTitle: 'slug',
    },
    fields: [
        {
            name: "name",
            required: true,
            type: "text",
            label: "Store Name",
            admin: {
                description: "This is the name of the store (e.g. Arnav's Store)",
            },
        },
        {
            name: "slug",
            type: "text",
            index: true,
            required: true,
            unique: true,
            access: {
                update: ({ req }) => isSuperAdmin(req.user),
            },
            admin: {
                description:
                    "This is the subdomain for the store (e.g. [slug].s+store.com)",
            },
        },
        {
            name: "image",
            type: "upload",
            relationTo: "media",
        },
        {
            name: "stripeAccountId",
            type: "text",
            required: true,
            access: {
                update: ({ req }) => isSuperAdmin(req.user),
            },
            admin: {
                description: "Stripe Account ID associated with your shop",
            },
        },
        {
            name: "stripeDetailsSubmitted",
            type: "checkbox",
            access: {
                update: ({ req }) => isSuperAdmin(req.user),
            },
            admin: {
                description: "You cannot create products until you submit your Stripe details",
            },
        },
    ],
};