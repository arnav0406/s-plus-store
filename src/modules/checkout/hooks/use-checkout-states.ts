import { parseAsBoolean, parseAsInteger, parseAsString, useQueryStates } from "nuqs";

export const useCheckoutStates = () => {
    return useQueryStates({
        session_id: parseAsString.withDefault(""),
        items: parseAsInteger.withDefault(1),
        success: parseAsBoolean.withDefault(false).withOptions({
            clearOnDefault: true,
        }),
        cancel: parseAsBoolean.withDefault(false).withOptions({
            clearOnDefault: true,
        }),
    });
};