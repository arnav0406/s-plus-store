"use client";

import { useEffect } from "react";

import { useTRPC } from "@/trpc/client";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useCart } from "../../hooks/use-cart";
import { generateTenantURL } from "@/lib/utils";
import { toast } from "sonner";
import { CheckoutItem } from "../components/checkout-item";
import { CheckoutSidebar } from "../components/checkout-sidebar";
import { InboxIcon, LoaderIcon } from "lucide-react";
import { useCheckoutStates } from "../../hooks/use-checkout-states";
import { useRouter } from "next/navigation";


interface CheckoutViewProps {
    tenantSlug: string;

}

export const CheckoutView = ({ tenantSlug }: CheckoutViewProps) => {
    const { productIds, removeProduct, clearCart } = useCart(tenantSlug);
    const [states, setStates] = useCheckoutStates();
    const router = useRouter();

    const trpc = useTRPC();
    const sessionId = states.session_id;
    const confirming = states.success && !!sessionId;
    const expected = Math.max(1, Math.min(100, states.items));
    const fulfillment = useQuery({
        ...trpc.checkout.fulfillment.queryOptions({ sessionId }),
        enabled: confirming,
        retry: 1,
        refetchInterval: ({ state }) =>
            state.dataUpdateCount < 15 && (state.data ?? 0) < expected ? 2000 : false,
    });
    const fulfilled = confirming && (fulfillment.data ?? 0) >= expected;

    const { data, error, isLoading } = useQuery(
        trpc.checkout.getProducts.queryOptions({
            ids: productIds,
        }, { enabled: !confirming })
    );

    const purchase = useMutation(trpc.checkout.purchase.mutationOptions({
        onMutate: () => {
            setStates({ success: false, cancel: false });
        },
        onSuccess: (data) => {
            window.location.assign(data.url);
        },
        onError: (error) => {
            if (error.data?.code === "UNAUTHORIZED") {
                // TODO: Modify when subdomains enabled
                router.push("/sign-in");
            }

            toast.error(error.message);
        },
    }));
    useEffect(() => {
        if (!fulfilled) return;
        clearCart();
        // Replace the Stripe return URL in one navigation. Updating the query
        // string separately can race the redirect and leave an empty checkout.
        window.location.replace("/library");
    }, [fulfilled, clearCart]);

    useEffect(() => {
        if (error?.data?.code === "NOT_FOUND") {
            clearCart();
            toast.warning("Invalid products found, cart cleared");
        }
    }, [error, clearCart]);

    if (confirming) {
        return (
            <div className="p-8 text-center" role="status">
                <p>{fulfillment.isError ? "Could not check your order." : "Waiting for order confirmation."}</p>
                <p>Your purchases will appear in your library once payment is confirmed.</p>
                <button className="underline" onClick={() => router.replace("/library")}>
                    Open library
                </button>
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="lg:pt-16 pt-4 px-4 lg:px-12">
                <div className="border border-black border-dashed flex items-center justify-center p-8 flex-col gap-y-4 bg-white w-full rounded-lg">
                    <LoaderIcon className=" text-muted-foreground animate-spin" />
                </div>
            </div>
        );
    }

    if (data?.totalDocs === 0) {
        return (
            <div className="lg:pt-16 pt-4 px-4 lg:px-12">
                <div className="border border-black border-dashed flex items-center justify-center p-8 flex-col gap-y-4 bg-white w-full rounded-lg">
                    <InboxIcon />

                    <p className="text-base font-medium">
                        No products found
                    </p>
                </div>
            </div>
        );
    }


    return (
        <div className="lg:pt-16 pt-4 px-4 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-7 gap-4 lg:gap-16">
                <div className="lg:col-span-4">
                    <div className="border rounded-md overflow-hidden bg-white">
                        {data?.docs.map((product, index) => (
                            <CheckoutItem
                                key={product.id}
                                isLast={index === data.docs.length - 1}
                                imageUrl={product.image?.url}
                                name={product.name}
                                productUrl={`${generateTenantURL(product.tenant.slug)}/products/${product.id}`}
                                tenantUrl={generateTenantURL(product.tenant.slug)}
                                tenantName={product.tenant.name}
                                price={product.price}
                                onRemove={() => removeProduct(product.id)}
                            />
                        ))}
                    </div>
                </div>
                <div className="lg:col-span-3">
                    <CheckoutSidebar
                        total={data?.totalPrice || 0}
                        onPurchase={() => purchase.mutate({ tenantSlug, productIds })}
                        isCanceled={states.cancel}
                        disabled={purchase.isPending}
                    />
                </div>
            </div>
        </div>
    );
};

