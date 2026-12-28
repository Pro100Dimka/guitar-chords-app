import React from "react";
import Renderer, { act } from "react-test-renderer";
import { Alert, AppState, type AppStateStatus, Platform } from "react-native";
import {
  ErrorCode,
  finishTransaction,
  getAvailablePurchases,
  getPendingTransactionsIOS,
  useIAP
} from "react-native-iap";
import type { Purchase, PurchaseIOS } from "react-native-iap";
import Support, {
  SUPPORT_PRODUCT,
  SUPPORT_PRODUCTS,
  useSupport
} from "../src/components/support";
import { Action } from "../src/screens/song/tools";

jest.mock("react-native-iap", () => ({
  fetchProducts: (request: unknown) => mockFetchProducts(request),
  useIAP: (options: NonNullable<Parameters<typeof useIAP>[0]>) => {
    mockCallbacks = options;
    return {
      connected: mockConnected,
      products: mockAvailable ? mockProducts : [],
      requestPurchase: mockRequestPurchase,
      fetchProducts: mockFetchProducts,
      reconnect: mockReconnect
    };
  },
  finishTransaction: jest.fn(),
  getAvailablePurchases: jest.fn(),
  getPendingTransactionsIOS: jest.fn(),
  ErrorCode: {
    UserCancelled: "user-cancelled",
    NetworkError: "network-error",
    ServiceDisconnected: "service-disconnected",
    ConnectionClosed: "connection-closed",
    InitConnection: "init-connection",
    IapNotAvailable: "iap-not-available",
    Pending: "pending",
    DeferredPayment: "deferred-payment"
  }
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mockTranslate })
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}));

let mockCallbacks: NonNullable<Parameters<typeof useIAP>[0]>;
let mockAvailable = true;
let mockConnected = true;
let mockProducts = [{ id: "freetune_support", displayPrice: "€1.99" }];
let mockTranslate: (key: string) => string = String;
let screen: Renderer.ReactTestRenderer;
const mockRequestPurchase = jest.fn();
const mockFetchProducts = jest.fn();
const mockReconnect = jest.fn();
const purchase: Purchase = {
  id: "transaction-1",
  productId: SUPPORT_PRODUCT,
  purchaseState: "purchased",
  platform: "android",
  store: "google",
  quantity: 1,
  transactionDate: 1,
  isAutoRenewing: false,
  purchaseToken: "test-token"
};
const iosPurchase: PurchaseIOS = {
  ...purchase,
  platform: "ios",
  store: "apple",
  transactionId: "transaction-1"
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, "OS", "android");
  mockAvailable = true;
  mockConnected = true;
  mockProducts = [{ id: "freetune_support", displayPrice: "€1.99" }];
  mockFetchProducts.mockImplementation(async () =>
    mockAvailable ? mockProducts : []
  );
  mockTranslate = String;
  useSupport.setState({ visible: true });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.mocked(finishTransaction).mockResolvedValue(undefined);
  jest.mocked(getAvailablePurchases).mockResolvedValue([]);
  jest.mocked(getPendingTransactionsIOS).mockResolvedValue([]);
});
afterEach(async () => {
  if (screen) await act(async () => screen.unmount());
  jest.restoreAllMocks();
});
async function open() {
  await act(async () => {
    screen = Renderer.create(<Support />);
  });
}
const payButton = () =>
  screen.root
    .findAllByType(Action)
    .find((node) => node.props.label.includes("€1.99"))!;

test.each(
  SUPPORT_PRODUCTS.flatMap((id) => [
    { platform: "ios" as const, id, receipt: iosPurchase },
    { platform: "android" as const, id, receipt: purchase }
  ])
)(
  "$platform purchases the chosen support amount: $id",
  async ({ platform, id, receipt }) => {
    jest.replaceProperty(Platform, "OS", platform);
    mockProducts = SUPPORT_PRODUCTS.map((productId, index) => ({
      id: productId,
      displayPrice: `localized-price-${index}`
    })).reverse();
    await open();
    expect(mockFetchProducts).toHaveBeenCalledWith({
      skus: SUPPORT_PRODUCTS,
      type: "in-app"
    });
    const choices = () =>
      screen.root
        .findAllByType(Action)
        .filter((node) => node.props.label.startsWith("localized-price-"));
    expect(choices().map((node) => node.props.label)).toEqual(
      SUPPORT_PRODUCTS.map((_, index) => `localized-price-${index}`)
    );
    await act(async () =>
      choices()[SUPPORT_PRODUCTS.indexOf(id)].props.onPress()
    );
    expect(mockRequestPurchase).toHaveBeenCalledWith({
      type: "in-app",
      request: { apple: { sku: id }, google: { skus: [id] } }
    });
    expect(choices().every((node) => node.props.disabled)).toBe(true);
    await act(async () =>
      mockCallbacks.onPurchaseSuccess!({ ...receipt, productId: id })
    );
    expect(finishTransaction).toHaveBeenCalledWith({
      purchase: { ...receipt, productId: id },
      isConsumable: true
    });
    expect(choices().every((node) => !node.props.disabled)).toBe(true);
  }
);

test("iOS shows only available store amounts and ignores unrelated pending purchases", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  jest
    .mocked(getPendingTransactionsIOS)
    .mockResolvedValue([
      { ...iosPurchase, productId: "another_product", purchaseState: "pending" }
    ]);
  await open();
  expect(
    screen.root
      .findAllByType(Action)
      .filter((node) => node.props.label === "€1.99")
  ).toHaveLength(1);
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
});

test("Android pending token and purchased order ID share one transaction lifecycle", async () => {
  await open();
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({
      ...purchase,
      id: purchase.purchaseToken!,
      purchaseState: "pending"
    })
  );
  expect(payButton().props.disabled).toBe(true);
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, id: "order-123" })
  );
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith("SupportThanks");
  expect(payButton().props.disabled).toBe(false);
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({
      ...purchase,
      id: purchase.purchaseToken!,
      purchaseState: "pending"
    })
  );
  expect(payButton().props.disabled).toBe(false);
});

test("reopening support reconciles a missed store purchase", async () => {
  await open();
  await act(async () => useSupport.setState({ visible: false }));
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await act(async () => useSupport.setState({ visible: true }));
  expect(getAvailablePurchases).toHaveBeenCalledTimes(2);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
});

test("a known purchased receipt takes precedence over a stale pending snapshot on retry", async () => {
  await open();
  jest.mocked(finishTransaction).mockRejectedValueOnce(new Error("offline"));
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, id: "order-123" })
  );
  jest
    .mocked(getAvailablePurchases)
    .mockResolvedValue([
      { ...purchase, id: purchase.purchaseToken!, purchaseState: "pending" }
    ]);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(finishTransaction).toHaveBeenCalledTimes(2);
  expect(payButton().props.disabled).toBe(false);
});

function observeAppState() {
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  return (state: AppStateStatus) =>
    listeners.forEach((listener) => listener(state));
}

test("foreground does not retry a disconnected store until the support sheet opens", async () => {
  const emit = observeAppState();
  mockConnected = false;
  useSupport.setState({ visible: false });
  await open();
  await emit("background");
  await emit("active");
  expect(mockReconnect).not.toHaveBeenCalled();
  await act(async () => useSupport.setState({ visible: true }));
  expect(mockReconnect).toHaveBeenCalledTimes(1);
});

test("Android dev startup leaves billing idle and opening support recovers purchases", async () => {
  useSupport.setState({ visible: false });
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await open();
  expect(getAvailablePurchases).not.toHaveBeenCalled();
  expect(mockFetchProducts).not.toHaveBeenCalled();

  await act(async () => useSupport.setState({ visible: true }));
  expect(finishTransaction).toHaveBeenCalledWith({
    purchase,
    isConsumable: true
  });
});

test("a hidden foreground check with no receipts leaves the support UI asleep", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  useSupport.setState({ visible: false });
  const emit = observeAppState();
  await open();
  const callbacks = mockCallbacks;
  await act(async () => {
    emit("background");
    emit("active");
  });
  expect(getPendingTransactionsIOS).toHaveBeenCalledTimes(2);
  expect(mockCallbacks).toBe(callbacks);
});

test("iOS recovers receipts at launch and on resume without querying hidden prices", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  useSupport.setState({ visible: false });
  const emit = observeAppState();
  jest.mocked(getPendingTransactionsIOS).mockResolvedValueOnce([iosPurchase]);
  await open();
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  await act(async () => {
    emit("background");
    emit("active");
  });
  expect(getPendingTransactionsIOS).toHaveBeenCalledTimes(2);
  expect(mockFetchProducts).not.toHaveBeenCalled();
  await act(async () => useSupport.setState({ visible: true }));
  expect(mockFetchProducts).toHaveBeenCalledTimes(1);
  expect(payButton().props.disabled).toBe(false);
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});

test("opening during a hidden receipt check loads prices without another receipt query", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  useSupport.setState({ visible: false });
  let finish!: () => void;
  jest.mocked(getPendingTransactionsIOS).mockReturnValueOnce(
    new Promise(resolve => { finish = () => resolve([]); })
  );
  await open();
  expect(mockFetchProducts).not.toHaveBeenCalled();
  await act(async () => useSupport.setState({ visible: true }));
  await act(async () => finish());
  expect(getPendingTransactionsIOS).toHaveBeenCalledTimes(1);
  expect(mockFetchProducts).toHaveBeenCalledTimes(1);
  expect(payButton().props.disabled).toBe(false);
});

test("foreground alone reconciles missed purchases while support stays closed", async () => {
  const emit = observeAppState();
  await open();
  await act(async () => useSupport.setState({ visible: false }));
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await act(async () => {
    emit("background");
    emit("active");
  });
  expect(getAvailablePurchases).toHaveBeenCalledTimes(2);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(useSupport.getState().visible).toBe(false);
  expect(mockFetchProducts).toHaveBeenCalledTimes(1);
});

test("foreground and opening events share one pending store refresh", async () => {
  const emit = observeAppState();
  await open();
  await act(async () => useSupport.setState({ visible: false }));
  let resolve!: (items: Purchase[]) => void;
  jest.mocked(getAvailablePurchases).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await act(async () => {
    emit("background");
    emit("active");
    useSupport.setState({ visible: true });
  });
  expect(getAvailablePurchases).toHaveBeenCalledTimes(2);
  await act(async () => resolve([purchase]));
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(payButton().props.disabled).toBe(false);
});

test.each(["android", "ios"] as const)(
  "%s checks the store again after returning during a stale receipt query",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const emit = observeAppState();
    const receipt = platform === "ios" ? iosPurchase : purchase;
    let finishOld!: () => void;
    const old = new Promise<never[]>((resolve) => { finishOld = () => resolve([]); });
    if (platform === "ios")
      jest.mocked(getPendingTransactionsIOS).mockReturnValueOnce(old).mockResolvedValueOnce([iosPurchase]);
    else
      jest.mocked(getAvailablePurchases).mockReturnValueOnce(old).mockResolvedValueOnce([purchase]);
    await open();
    expect(payButton().props.disabled).toBe(true);
    await act(async () => {
      emit("background");
      emit("active");
      emit("active");
    });
    expect(mockFetchProducts).toHaveBeenCalledTimes(1);
    await act(async () => finishOld());
    expect(finishTransaction).toHaveBeenCalledWith({ purchase: receipt, isConsumable: true });
    expect(finishTransaction).toHaveBeenCalledTimes(1);
    expect(mockFetchProducts).toHaveBeenCalledTimes(2);
    expect(mockRequestPurchase).not.toHaveBeenCalled();
  }
);

test("an iOS retry interrupted by a background transition cannot clear Ask to Buy", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  const emit = observeAppState();
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () => mockCallbacks.onPurchaseError!({
    code: ErrorCode.DeferredPayment, message: "Awaiting approval"
  }));
  jest.mocked(getPendingTransactionsIOS).mockImplementationOnce(async () => {
    emit("background");
    emit("active");
    return [];
  });
  const retry = () => screen.root.findAllByType(Action)
    .find(node => node.props.label === "Retry")!.props.onPress();
  await act(async () => retry());
  expect(getPendingTransactionsIOS).toHaveBeenCalledTimes(3);
  expect(payButton().props.disabled).toBe(true);
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  await act(async () => retry());
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
});

test("unmount cancels the queued foreground check", async () => {
  const emit = observeAppState();
  let finishOld!: () => void;
  jest.mocked(getAvailablePurchases).mockReturnValueOnce(
    new Promise((resolve) => { finishOld = () => resolve([]); })
  );
  await open();
  await act(async () => {
    emit("background");
    emit("active");
    screen.unmount();
  });
  await act(async () => finishOld());
  expect(mockFetchProducts).toHaveBeenCalledTimes(1);
  expect(getAvailablePurchases).toHaveBeenCalledTimes(1);
});

test("late pending events cannot downgrade a completed purchase", async () => {
  await open();
  await act(async () => mockCallbacks.onPurchaseSuccess!(purchase));
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, purchaseState: "pending" })
  );
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
});

test("an empty store snapshot cannot erase a newer pending event", async () => {
  let resolve!: (items: Purchase[]) => void;
  jest.mocked(getAvailablePurchases).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await open();
  expect(getAvailablePurchases).toHaveBeenCalledTimes(1);
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, purchaseState: "pending" })
  );
  await act(async () => resolve([]));
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  expect(payButton().props.disabled).toBe(true);
});

test("a stale purchase refresh cannot resurrect a completed pending transaction", async () => {
  let resolve!: (items: Purchase[]) => void;
  jest.mocked(getAvailablePurchases).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await open();
  await act(async () => mockCallbacks.onPurchaseSuccess!(purchase));
  await act(async () => resolve([{ ...purchase, purchaseState: "pending" }]));
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
});

test("language refresh waits for an in-flight finalization before enabling payment", async () => {
  let finish!: () => void;
  jest.mocked(finishTransaction).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await open();
  mockTranslate = (key) => key;
  await act(async () => screen.update(<Support />));
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(payButton().props.disabled).toBe(false);
});

test("one successful transaction cannot hide another failed finalization", async () => {
  jest
    .mocked(getAvailablePurchases)
    .mockResolvedValue([
      purchase,
      { ...purchase, id: "transaction-2", purchaseToken: "test-token-2" }
    ]);
  jest.mocked(finishTransaction).mockRejectedValueOnce(new Error("offline"));
  await open();
  expect(payButton().props.disabled).toBe(true);
  expect(
    screen.root
      .findAllByType(Action)
      .some((node) => node.props.label === "Retry")
  ).toBe(true);
});

test("opening support never purchases; explicit tap requests a one-time store purchase", async () => {
  await open();
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledWith({
    type: "in-app",
    request: {
      apple: { sku: SUPPORT_PRODUCT },
      google: { skus: [SUPPORT_PRODUCT] }
    }
  });
  expect(payButton().props.disabled).toBe(true);
});
test("confirmed purchase is consumed once despite duplicate events", async () => {
  await open();
  await act(async () => {
    mockCallbacks.onPurchaseSuccess!(purchase);
    mockCallbacks.onPurchaseSuccess!(purchase);
  });
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(finishTransaction).toHaveBeenCalledWith({
    purchase,
    isConsumable: true
  });
  expect(Alert.alert).toHaveBeenCalledWith("SupportThanks");
});
test("pending purchases are not consumed or charged again", async () => {
  await open();
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, purchaseState: "pending" })
  );
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});
test("unfinished transactions recover at launch without another payment", async () => {
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await open();
  expect(finishTransaction).toHaveBeenCalledWith({
    purchase,
    isConsumable: true
  });
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});
test("failed finalization can be retried without paying again", async () => {
  jest.mocked(finishTransaction).mockRejectedValueOnce(new Error("offline"));
  await open();
  await act(async () => mockCallbacks.onPurchaseSuccess!(purchase));
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(payButton().props.disabled).toBe(true);
  jest.mocked(getAvailablePurchases).mockResolvedValue([purchase]);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(finishTransaction).toHaveBeenCalledTimes(2);
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  expect(payButton().props.disabled).toBe(false);
});
test("unrelated products are never consumed", async () => {
  await open();
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, productId: "other" })
  );
  expect(finishTransaction).not.toHaveBeenCalled();
});
test.each(["android", "ios"] as const)(
  "%s late cancellation preserves the store error after a failed foreground check",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const emit = observeAppState();
    await open();
    await act(async () => payButton().props.onPress());
    const receipts =
      platform === "ios" ? getPendingTransactionsIOS : getAvailablePurchases;
    jest.mocked(receipts).mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      emit("background");
      emit("active");
    });
    const unavailable = () =>
      screen.root.findAllByProps({ children: "SupportUnavailable" }).length > 0;
    expect(unavailable()).toBe(true);
    await act(async () =>
      mockCallbacks.onPurchaseError!({
        code: ErrorCode.UserCancelled,
        message: "Cancelled"
      })
    );
    expect(payButton().props.disabled).toBe(true);
    expect(unavailable()).toBe(true);
    await act(async () => {
      emit("background");
      emit("active");
    });
    expect(unavailable()).toBe(false);
    expect(payButton().props.disabled).toBe(false);
    expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
    expect(finishTransaction).not.toHaveBeenCalled();
  }
);

test("cancellation unlocks the button without showing success", async () => {
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () =>
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.UserCancelled,
      message: "Cancelled"
    })
  );
  expect(payButton().props.disabled).toBe(false);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(finishTransaction).not.toHaveBeenCalled();
});
test.each(["android", "ios"] as const)(
  "%s uses refreshed prices and removes withdrawn offers on foreground",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const emit = observeAppState();
    await open();
    expect(payButton().props.disabled).toBe(false);
    // useIAP.products retains the first entry for an existing id.
    mockFetchProducts.mockResolvedValueOnce([
      { id: SUPPORT_PRODUCT, displayPrice: "€2.49" }
    ]);
    await act(async () => {
      emit("background");
      emit("active");
    });
    const prices = () =>
      screen.root.findAllByType(Action).map((node) => node.props.label);
    expect(prices()).toContain("€2.49");
    expect(payButton()).toBeUndefined();
    mockFetchProducts.mockResolvedValueOnce([]);
    await act(async () => {
      emit("background");
      emit("active");
    });
    expect(prices()).not.toContain("€2.49");
    expect(prices()).toContain("Retry");
    expect(mockRequestPurchase).not.toHaveBeenCalled();
  }
);

test("a failed price refresh cannot reuse an offer or block receipt recovery", async () => {
  const emit = observeAppState();
  await open();
  mockFetchProducts.mockRejectedValueOnce(new Error("offline"));
  jest.mocked(getAvailablePurchases).mockResolvedValueOnce([purchase]);
  await act(async () => {
    emit("background");
    emit("active");
  });
  expect(payButton()).toBeUndefined();
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});

test.each(["", "  "])(
  "a missing store price (%j) cannot be purchased",
  async (displayPrice) => {
    mockProducts = [{ id: SUPPORT_PRODUCT, displayPrice }];
    await open();
    expect(
      screen.root.findAllByType(Action).map((node) => node.props.label)
    ).toEqual(["Close", "Retry"]);
    expect(getAvailablePurchases).toHaveBeenCalledTimes(1);
    expect(mockRequestPurchase).not.toHaveBeenCalled();
  }
);

test("unconfigured store never shows a payment button or invented price", async () => {
  mockAvailable = false;
  await open();
  expect(payButton()).toBeUndefined();
  expect(mockRequestPurchase).not.toHaveBeenCalled();
});
test("deferred payment returned as a rejection blocks another charge", async () => {
  mockRequestPurchase.mockRejectedValueOnce({
    code: ErrorCode.DeferredPayment
  });
  await open();
  await act(async () => payButton().props.onPress());
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  expect(finishTransaction).not.toHaveBeenCalled();
});

test("a synchronous native finalization failure releases the processing lock", async () => {
  jest.mocked(finishTransaction).mockImplementationOnce(() => {
    throw new Error("Native billing bridge is unavailable");
  });
  await open();
  await act(async () => mockCallbacks.onPurchaseSuccess!(purchase));
  expect(payButton().props.disabled).toBe(true);
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(finishTransaction).toHaveBeenCalledTimes(2);
  expect(payButton().props.disabled).toBe(false);
});

test.each(["pending", "deferred"])(
  "retry preserves a repeated %s notification during the store query",
  async (kind) => {
    await open();
    const notify = () =>
      kind === "pending"
        ? mockCallbacks.onPurchaseSuccess!({
            ...purchase,
            purchaseState: "pending"
          })
        : mockCallbacks.onPurchaseError!({
            code: ErrorCode.DeferredPayment,
            message: "Deferred"
          });
    await act(async () => notify());
    let resolve!: (items: Purchase[]) => void;
    jest.mocked(getAvailablePurchases).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const retry = () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "Retry")!
        .props.onPress();
    await act(async () => retry());
    expect(getAvailablePurchases).toHaveBeenCalledTimes(2);
    await act(async () => notify());
    await act(async () => resolve([]));
    expect(payButton().props.disabled).toBe(true);
    await act(async () => retry());
    expect(payButton().props.disabled).toBe(false);
  }
);

test("Android explicit retry unlocks a deferred request only after the store confirms no pending purchase", async () => {
  mockRequestPurchase.mockRejectedValueOnce({ code: ErrorCode.Pending });
  await open();
  await act(async () => payButton().props.onPress());
  expect(payButton().props.disabled).toBe(true);
  const retry = () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!;
  jest
    .mocked(getAvailablePurchases)
    .mockRejectedValueOnce(new Error("offline"));
  await act(async () => retry().props.onPress());
  expect(payButton().props.disabled).toBe(true);
  jest
    .mocked(getAvailablePurchases)
    .mockResolvedValueOnce([{ ...purchase, purchaseState: "pending" }]);
  await act(async () => retry().props.onPress());
  expect(payButton().props.disabled).toBe(true);
  await act(async () => retry().props.onPress());
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
});

test.each([
  ["ios", "requesting"],
  ["ios", "deferred"],
  ["android", "requesting"],
  ["android", "deferred"]
] as const)(
  "a different %s amount cannot unlock a %s support payment",
  async (platform, phase) => {
    jest.replaceProperty(Platform, "OS", platform);
    const receipt = platform === "ios" ? iosPurchase : purchase;
    const otherId = SUPPORT_PRODUCTS[1];
    mockProducts.push({ id: otherId, displayPrice: "€4.99" });
    await open();
    await act(async () => payButton().props.onPress());
    if (phase === "deferred")
      await act(async () =>
        mockCallbacks.onPurchaseError!({
          code: ErrorCode.DeferredPayment,
          message: "Awaiting approval"
        })
      );
    const older = {
      ...receipt,
      id: "older",
      purchaseToken: "older-token",
      transactionId: "older",
      productId: otherId
    };
    await act(async () => mockCallbacks.onPurchaseSuccess!(older));
    expect(finishTransaction).toHaveBeenCalledWith({
      purchase: older,
      isConsumable: true
    });
    expect(payButton().props.disabled).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalledWith("SupportThanks");
    expect(
      screen.root.findAllByProps({ children: "SupportThanks" })
    ).toHaveLength(0);
    expect(
      screen.root.findAllByProps({ children: "SupportPending" }).length
    ).toBeGreaterThan(0);
    await act(async () =>
      mockCallbacks.onPurchaseError!({
        code: ErrorCode.UserCancelled,
        message: "Cancelled",
        productId: otherId
      })
    );
    expect(payButton().props.disabled).toBe(true);
    await act(async () => payButton().props.onPress());
    expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
    await act(async () => mockCallbacks.onPurchaseSuccess!(receipt));
    expect(finishTransaction).toHaveBeenCalledTimes(2);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith("SupportThanks");
    expect(payButton().props.disabled).toBe(false);
  }
);

test("late finalization of another iOS amount cannot replace cancellation with success", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  let finish!: () => void;
  jest.mocked(finishTransaction).mockImplementationOnce(
    () => new Promise<void>((resolve) => { finish = resolve; })
  );
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({
      ...iosPurchase,
      productId: SUPPORT_PRODUCTS[1],
      id: "older",
      transactionId: "older"
    })
  );
  await act(async () =>
    mockCallbacks.onPurchaseError!({
      productId: SUPPORT_PRODUCT,
      code: ErrorCode.UserCancelled,
      message: "Cancelled"
    })
  );
  expect(payButton().props.disabled).toBe(true);
  await act(async () => finish());
  expect(finishTransaction).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(screen.root.findAllByProps({ children: "SupportThanks" })).toHaveLength(0);
  expect(payButton().props.disabled).toBe(false);
});

test("an unassigned iOS cancellation cannot release a deferred amount", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  mockProducts.push({ id: SUPPORT_PRODUCTS[1], displayPrice: "€4.99" });
  await open();
  const press = async (label: string) =>
    act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === label)!
        .props.onPress()
    );
  mockRequestPurchase.mockRejectedValueOnce({ code: ErrorCode.DeferredPayment });
  await press("€4.99");
  await press("Retry");
  await act(async () => payButton().props.onPress());
  await act(async () =>
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.DeferredPayment,
      message: "Awaiting approval"
    })
  );
  // react-native-iap 14.7.20 drops productId from native error events.
  await act(async () =>
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.UserCancelled,
      message: "Cancelled"
    })
  );
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledTimes(2);
  await press("Retry");
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test.each(["ios", "android"] as const)("%s cancellation only unlocks the requested support amount", async (platform) => {
  jest.replaceProperty(Platform, "OS", platform);
  await open();
  await act(async () => payButton().props.onPress());
  const cancel = (productId: string) =>
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.UserCancelled,
      message: "Cancelled",
      productId
    });
  await act(async () => cancel(SUPPORT_PRODUCTS[1]));
  expect(payButton().props.disabled).toBe(true);
  await act(async () => cancel(SUPPORT_PRODUCT));
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test.each(["ios", "android"] as const)(
  "%s retry without an offer cannot release a deferred request on the next automatic refresh",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const emit = observeAppState();
    await open();
    await act(async () => payButton().props.onPress());
    await act(async () =>
      mockCallbacks.onPurchaseError!({
        code: ErrorCode.DeferredPayment,
        message: "Deferred",
        productId: SUPPORT_PRODUCT
      })
    );
    const retry = () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "Retry")!
        .props.onPress();
    mockFetchProducts
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: SUPPORT_PRODUCT, displayPrice: " " }]);
    for (let attempt = 0; attempt < 3; attempt++) {
      await act(async () => retry());
      expect(payButton()).toBeUndefined();
      expect(
        screen.root.findAllByProps({ children: "SupportRetryPermission" })
      ).toHaveLength(0);
      expect(
        screen.root.findAllByProps({ children: "SupportPending" }).length
      ).toBeGreaterThan(0);
    }
    await act(async () => {
      emit("background");
      emit("active");
    });
    expect(payButton().props.disabled).toBe(true);
    await act(async () => payButton().props.onPress());
    expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
    await act(async () => retry());
    expect(payButton().props.disabled).toBe(false);
    expect(finishTransaction).not.toHaveBeenCalled();
  }
);

test("iOS explicit retry permits a new Ask to Buy request without claiming approval", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  mockRequestPurchase.mockRejectedValueOnce({
    code: ErrorCode.DeferredPayment
  });
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(false);
  expect(Alert.alert).not.toHaveBeenCalledWith("SupportThanks");
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledTimes(2);
});

test("an iOS store restriction during refresh does not release Ask to Buy on reconnect", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  const emit = observeAppState();
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () => mockCallbacks.onPurchaseError!({
    code: ErrorCode.DeferredPayment, message: "Awaiting approval"
  }));
  mockFetchProducts.mockImplementationOnce(async () => {
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.IapNotAvailable, message: "Payments unavailable"
    });
    throw new Error("Payments unavailable");
  });
  const foreground = () => act(async () => {
    emit("background");
    emit("active");
  });
  await foreground();
  expect(payButton()).toBeUndefined();
  await foreground();
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test.each([
  ["ios", ErrorCode.IapNotAvailable],
  ["ios", ErrorCode.NetworkError],
  ["ios", ErrorCode.InitConnection],
  ["android", ErrorCode.ConnectionClosed],
  ["android", ErrorCode.ServiceDisconnected]
] as const)("%s store interruption (%s) does not cancel an outstanding approval", async (platform, code) => {
  jest.replaceProperty(Platform, "OS", platform);
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () => mockCallbacks.onPurchaseError!({
    code: ErrorCode.DeferredPayment, message: "Deferred", productId: SUPPORT_PRODUCT
  }));
  expect(payButton().props.disabled).toBe(true);
  await act(async () => mockCallbacks.onPurchaseError!({ code, message: "Disconnected" }));
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  await act(async () => mockCallbacks.onPurchaseError!({
    code: ErrorCode.UserCancelled, message: "Cancelled", productId: SUPPORT_PRODUCT
  }));
  expect(payButton().props.disabled).toBe(false);
  expect(finishTransaction).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test("automatic iOS refreshes do not treat an absent Ask to Buy transaction as approval", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  const emit = observeAppState();
  mockRequestPurchase.mockRejectedValueOnce({
    code: ErrorCode.DeferredPayment
  });
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () => useSupport.setState({ visible: false }));
  await act(async () => {
    emit("background");
    emit("active");
    useSupport.setState({ visible: true });
  });
  expect(payButton().props.disabled).toBe(true);
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  expect(finishTransaction).not.toHaveBeenCalled();
});

test("cached prices stay disabled until the store confirms outstanding transactions", async () => {
  jest
    .mocked(getAvailablePurchases)
    .mockRejectedValueOnce(new Error("offline"));
  await open();
  expect(payButton().props.disabled).toBe(true);
  await act(async () => payButton().props.onPress());
  expect(mockRequestPurchase).not.toHaveBeenCalled();
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(false);
});

test("an iOS retry cannot treat an unavailable store as an empty transaction list", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  await open();
  await act(async () => payButton().props.onPress());
  await act(async () => mockCallbacks.onPurchaseError!({
    code: ErrorCode.DeferredPayment, message: "Awaiting approval"
  }));
  jest.mocked(getPendingTransactionsIOS).mockImplementationOnce(async () => {
    mockCallbacks.onPurchaseError!({
      code: ErrorCode.IapNotAvailable, message: "Payments unavailable"
    });
    return [];
  });
  const retry = () => screen.root.findAllByType(Action)
    .find(node => node.props.label === "Retry")!.props.onPress();
  await act(async () => retry());
  expect(payButton().props.disabled).toBe(true);
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
  expect(finishTransaction).not.toHaveBeenCalled();
  await act(async () => retry());
  expect(payButton().props.disabled).toBe(false);
});

test("iOS retry keeps payment blocked if the transaction query fails", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  mockRequestPurchase.mockRejectedValueOnce({
    code: ErrorCode.DeferredPayment
  });
  await open();
  await act(async () => payButton().props.onPress());
  jest
    .mocked(getPendingTransactionsIOS)
    .mockRejectedValueOnce(new Error("offline"));
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(true);
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
});

test("Ask to Buy retry cannot bypass a real purchased transaction awaiting finalization", async () => {
  jest.replaceProperty(Platform, "OS", "ios");
  mockRequestPurchase.mockRejectedValueOnce({
    code: ErrorCode.DeferredPayment
  });
  await open();
  await act(async () => payButton().props.onPress());
  jest.mocked(getPendingTransactionsIOS).mockResolvedValue([iosPurchase]);
  jest.mocked(finishTransaction).mockRejectedValueOnce(new Error("offline"));
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(true);
  expect(mockRequestPurchase).toHaveBeenCalledTimes(1);
});

test("retry clears a pending purchase that is no longer returned by the store", async () => {
  await open();
  await act(async () =>
    mockCallbacks.onPurchaseSuccess!({ ...purchase, purchaseState: "pending" })
  );
  expect(payButton().props.disabled).toBe(true);
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((x) => x.props.label === "Retry")!
      .props.onPress()
  );
  expect(payButton().props.disabled).toBe(false);
});

test("iOS retries a known unfinished consumable even when active entitlements are empty", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "ios");
  try {
    await open();
    jest.mocked(finishTransaction).mockRejectedValueOnce(new Error("offline"));
    await act(async () => mockCallbacks.onPurchaseSuccess!(iosPurchase));
    expect(payButton().props.disabled).toBe(true);
    await act(async () =>
      screen.root
        .findAllByType(Action)
        .find((node) => node.props.label === "Retry")!
        .props.onPress()
    );
    expect(finishTransaction).toHaveBeenCalledTimes(2);
    expect(mockRequestPurchase).not.toHaveBeenCalled();
    expect(payButton().props.disabled).toBe(false);
  } finally {
    platform.restore();
  }
});

test("iOS recovers unfinished consumables from the pending transaction API at startup", async () => {
  const platform = jest.replaceProperty(Platform, "OS", "ios");
  try {
    const item = iosPurchase;
    jest.mocked(getPendingTransactionsIOS).mockResolvedValue([item]);
    await open();
    expect(getAvailablePurchases).not.toHaveBeenCalled();
    expect(getPendingTransactionsIOS).toHaveBeenCalledTimes(1);
    expect(finishTransaction).toHaveBeenCalledWith({
      purchase: item,
      isConsumable: true
    });
    expect(mockRequestPurchase).not.toHaveBeenCalled();
  } finally {
    platform.restore();
  }
});

test("a second failed finalization keeps another payment blocked", async () => {
  await open();
  jest.mocked(finishTransaction).mockRejectedValue(new Error("offline"));
  await act(async () => mockCallbacks.onPurchaseSuccess!(purchase));
  await act(async () =>
    screen.root
      .findAllByType(Action)
      .find((node) => node.props.label === "Retry")!
      .props.onPress()
  );
  expect(finishTransaction).toHaveBeenCalledTimes(2);
  expect(payButton().props.disabled).toBe(true);
});
