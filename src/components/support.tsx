import palette from "../theme/palette";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Image,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import Text from "./styled-text";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import {
  ErrorCode,
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  getPendingTransactionsIOS,
  type Product,
  Purchase,
  useIAP
} from "react-native-iap";
import { Action, Sheet, styles } from "../screens/song/tools";

export const SUPPORT_PRODUCT = "freetune_support";
export const SUPPORT_PRODUCTS = [
  SUPPORT_PRODUCT,
  "freetune_support_499",
  "freetune_support_999",
  "freetune_support_2499",
  "freetune_support_4999",
  "freetune_support_9999"
];
export const useSupport = create(() => ({ visible: false }));
const purchaseErrors: Record<string, string> = {
  [ErrorCode.UserCancelled]: "",
  [ErrorCode.Pending]: "SupportPending",
  [ErrorCode.DeferredPayment]: "SupportPending"
};
const purchaseKey = (purchase: Purchase) =>
  purchase.platform === "android" && purchase.purchaseToken
    ? purchase.purchaseToken
    : purchase.id;

export default function Support() {
  const visible = useSupport((state) => state.visible);
  const [opened, setOpened] = useState(visible);
  useEffect(() => {
    if (visible) setOpened(true);
  }, [visible]);
  // Android dev APKs may be sideloaded without a working Play Billing service.
  // Keep the session mounted after opening so in-flight payments can finish.
  if (__DEV__ && Platform.OS === "android" && !visible && !opened) return null;
  return <SupportSession visible={visible} />;
}

function SupportSession({ visible }: { visible: boolean }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("SupportUnavailable");
  const [storeChecked, setStoreChecked] = useState(false);
  const [availableProducts, setProducts] = useState<
    Pick<Product, "id" | "displayPrice">[]
  >([]);
  const processing = useRef(new Map<string, Promise<void>>());
  const completed = useRef(new Set<string>());
  const unfinished = useRef(new Map<string, Purchase>());
  const refreshing = useRef(0);
  const requesting = useRef<string | null>(null);
  const deferred = useRef<{ productId?: string } | null>(null);
  const pendingPurchases = useRef(new Map<string, symbol>());
  const refreshOperation = useRef<Promise<boolean> | null>(null);
  const foregroundRefresh = useRef<(() => Promise<boolean>) | null>(null);
  const previouslyConnected = useRef(false);
  const updateState = useCallback((message?: string) => {
    setBusy(
      refreshing.current > 0 ||
        requesting.current !== null ||
        processing.current.size > 0
    );
    const waiting =
      deferred.current !== null || pendingPurchases.current.size > 0;
    setPending(waiting || unfinished.current.size > 0);
    if (unfinished.current.size) setStatus("SupportFinishError");
    else if (waiting) setStatus("SupportPending");
    else if (message !== undefined) setStatus(message);
  }, []);
  const complete = useCallback(
    async (purchase: Purchase) => {
      if (!SUPPORT_PRODUCTS.includes(purchase.productId)) return;
      const id = purchaseKey(purchase);
      if (completed.current.has(id)) return;
      const current = processing.current.get(id);
      if (current) return current;
      // StoreKit can deliver an older amount while another request is open.
      if (requesting.current === purchase.productId) requesting.current = null;
      if (purchase.purchaseState !== "purchased") {
        pendingPurchases.current.set(id, Symbol());
        updateState();
        return;
      }
      if (
        !deferred.current?.productId ||
        deferred.current.productId === purchase.productId
      )
        deferred.current = null;
      pendingPurchases.current.delete(id);
      // Finishing an older amount must not announce success for the open request.
      const notify = !requesting.current && !deferred.current;
      const task = Promise.resolve().then(async () => {
        try {
          await finishTransaction({ purchase, isConsumable: true });
          completed.current.add(id);
          unfinished.current.delete(id);
          if (notify) Alert.alert(t("SupportThanks"));
        } catch {
          unfinished.current.set(id, purchase);
        } finally {
          processing.current.delete(id);
          updateState(notify ? "SupportThanks" : undefined);
        }
      });
      processing.current.set(id, task);
      updateState();
      return task;
    },
    [t, updateState]
  );
  const showPurchaseError = (code: string, productId?: string | null) => {
    const active = requesting.current ?? deferred.current?.productId;
    if (productId && active && productId !== active) return;
    // An iOS cancellation without a SKU can belong to an earlier amount.
    // Keep the deferred request until a matching result or a checked retry.
    if (
      deferred.current &&
      ((Platform.OS === "ios" &&
        !productId &&
        code === ErrorCode.UserCancelled) ||
        code === ErrorCode.NetworkError ||
        code === ErrorCode.IapNotAvailable ||
        code === ErrorCode.ServiceDisconnected ||
        code === ErrorCode.ConnectionClosed ||
        code === ErrorCode.InitConnection)
    ) {
      // An interruption invalidates an in-flight retry even when the installed
      // iOS bridge reports an empty snapshot. Keep the original amount.
      if (refreshing.current) deferred.current = { ...deferred.current };
      return;
    }
    const message = purchaseErrors[code] ?? "SupportError";
    requesting.current = null;
    deferred.current =
      message === "SupportPending" ? { productId: productId || active } : null;
    updateState(message);
  };
  const { connected, requestPurchase, reconnect } = useIAP({
    onPurchaseSuccess: (purchase) => void complete(purchase),
    onPurchaseError: (error) => showPurchaseError(error.code, error.productId),
    onError: () => setStatus("SupportUnavailable")
  });
  const refresh = useCallback(() => {
    if (refreshOperation.current) {
      // A newly opened sheet can join an otherwise silent receipt check.
      if (useSupport.getState().visible && refreshing.current) {
        updateState();
        setStatus("SupportLoading");
      }
      return refreshOperation.current;
    }
    const task = (async () => {
      refreshing.current++;
      setStoreChecked(false);
      if (useSupport.getState().visible) {
        updateState();
        setStatus("SupportLoading");
      }
      try {
        if (!connected && !(await reconnect())) {
          setProducts([]);
          setStatus("SupportUnavailable");
          return false;
        }
        // useIAP.products keeps the first price per SKU across refreshes.
        // Replace the list even if the store withdraws every offer.
        const loadPrices = async () => {
          try {
            const skus = SUPPORT_PRODUCTS;
            const offers = await fetchProducts({ skus, type: "in-app" });
            const priced = skus.flatMap((id) => {
              const product = offers?.find(
                (item) => item.id === id && item.displayPrice.trim()
              );
              return product ? [product] : [];
            });
            setProducts(priced);
            return priced.length > 0;
          } catch {
            // Receipt recovery must still run when the catalog is unavailable.
            setProducts([]);
            setStatus("SupportUnavailable");
            return false;
          }
        };
        // A hidden session only needs receipts. Opening the sheet shares
        // this operation, even when the store query is still in flight.
        const showOffers = useSupport.getState().visible;
        let hasOffer = showOffers && (await loadPrices());
        const pendingAtQuery = new Map(pendingPurchases.current);
        const storePurchases = await (Platform.OS === "ios"
          ? getPendingTransactionsIOS()
          : getAvailablePurchases());
        const purchases = [
          ...new Map(
            [...storePurchases, ...unfinished.current.values()].map((item) => [
              purchaseKey(item),
              item
            ])
          ).values()
        ];
        // Preserve events received during the query, even for the same token.
        pendingAtQuery.forEach((event, id) => {
          if (pendingPurchases.current.get(id) === event)
            pendingPurchases.current.delete(id);
        });
        await Promise.all([
          ...processing.current.values(),
          ...purchases.map(complete)
        ]);
        if (
          !showOffers &&
          !foregroundRefresh.current &&
          useSupport.getState().visible
        )
          hasOffer = await loadPrices();
        if (hasOffer && !foregroundRefresh.current) setStoreChecked(true);
        setStatus((current) =>
          current === "SupportLoading" ? "SupportUnavailable" : current
        );
        // A receipt check alone cannot authorize a retry without a price.
        return hasOffer && !foregroundRefresh.current;
      } catch {
        setStatus("SupportUnavailable");
        return false;
      } finally {
        refreshing.current--;
        updateState();
      }
    })().finally(() => {
      refreshOperation.current = null;
      const next = foregroundRefresh.current;
      foregroundRefresh.current = null;
      if (next) void next();
    });
    refreshOperation.current = task;
    return task;
  }, [connected, reconnect, complete, updateState]);
  useEffect(
    () => () => {
      foregroundRefresh.current = null;
    },
    []
  );
  useEffect(() => {
    if (!connected) return;
    previouslyConnected.current = true;
    void refresh();
  }, [connected, refresh]);
  useEffect(() => {
    if (visible) void refresh();
  }, [visible, refresh]);
  useEffect(() => {
    let previous = AppState.currentState;
    const listener = AppState.addEventListener("change", (next) => {
      if (
        next === "active" &&
        previous !== "active" &&
        (visible ||
          previouslyConnected.current ||
          deferred.current ||
          pendingPurchases.current.size > 0 ||
          unfinished.current.size > 0)
      ) {
        // A query started before leaving the app can miss a purchase made
        // in the background. Serialize one fresh check after it settles.
        if (refreshOperation.current) foregroundRefresh.current = refresh;
        else void refresh();
      }
      previous = next;
    });
    return () => listener.remove();
  }, [refresh, visible]);
  const retry = async () => {
    const deferredAtRetry = deferred.current;
    const checked = await refresh();
    if (
      checked &&
      deferred.current &&
      deferred.current === deferredAtRetry &&
      !pendingPurchases.current.size &&
      !unfinished.current.size &&
      !processing.current.size &&
      !requesting.current
    ) {
      deferred.current = null;
      updateState(Platform.OS === "ios" ? "SupportRetryPermission" : "");
    }
  };
  const purchase = async (productId: string) => {
    if (
      busy ||
      !storeChecked ||
      pending ||
      requesting.current ||
      refreshing.current ||
      processing.current.size ||
      unfinished.current.size ||
      deferred.current ||
      pendingPurchases.current.size ||
      !availableProducts.some((item) => item.id === productId) ||
      !connected
    )
      return;
    requesting.current = productId;
    updateState();
    setStatus("");
    try {
      await requestPurchase({
        type: "in-app",
        request: {
          apple: { sku: productId },
          google: { skus: [productId] }
        }
      });
    } catch (error) {
      showPurchaseError(
        typeof error === "object" &&
          error !== null &&
          "code" in error &&
          typeof error.code === "string"
          ? error.code
          : "",
        productId
      );
    }
  };
  const { height } = useWindowDimensions();
  const storeReady = connected && storeChecked && availableProducts.length > 0;
  // Cancellation clears payment feedback, not the result of a store check.
  const feedback = status === "SupportUnavailable" && storeReady ? "" : status;
  const storeMessage = storeReady ? "" : "SupportUnavailable";
  const message =
    feedback || (busy || pending ? "SupportPending" : storeMessage);
  if (!visible) return null;
  return (
    <Sheet
      musical
      title={t("SupportDeveloper")}
      onClose={() => useSupport.setState({ visible: false })}
    >
      <Image
        source={require("../../assets/images/gold-heart.webp")}
        style={[
          supportStyles.heroIcon,
          height < 500 && supportStyles.compactHero
        ]}
      />
      <Text style={supportStyles.intro}>{t("SupportHint")}</Text>
      <View style={supportStyles.amounts}>
        {availableProducts.map((product) => (
          <Action
            key={product.id}
            glass
            label={product.displayPrice}
            accessibilityLabel={`${t("SupportDeveloper")} · ${product.displayPrice}`}
            style={supportStyles.amount}
            disabled={busy || pending || !storeReady}
            onPress={() => void purchase(product.id)}
          />
        ))}
      </View>
      {!!message && <Text style={styles.glassText}>{t(message)}</Text>}
      {!busy &&
        (!storeReady ||
          pending ||
          ["SupportError", "SupportFinishError"].includes(status)) && (
          <Action glass label={t("Retry")} onPress={() => void retry()} />
        )}
    </Sheet>
  );
}

const supportStyles = StyleSheet.create({
  amounts: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "center"
  },
  amount: { minWidth: "30%", flexGrow: 1, flexBasis: "30%" },
  intro: {
    color: palette.glass.ink,
    fontSize: 17,
    lineHeight: 26,
    textAlign: "center",
    marginBottom: 8
  },
  compactHero: { width: 90, height: 90, marginTop: 0, marginBottom: 0 },
  heroIcon: {
    alignSelf: "center",
    marginTop: 16,
    marginBottom: 12,
    width: 168,
    height: 168
  }
});
/* global __DEV__ */
