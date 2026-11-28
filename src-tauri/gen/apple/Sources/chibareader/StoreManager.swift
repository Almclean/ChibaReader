import Foundation
import Observation
import StoreKit
import SwiftUI
import UIKit

enum ChibaStoreError: LocalizedError {
  case failedVerification

  var errorDescription: String? {
    switch self {
    case .failedVerification:
      return "StoreKit could not verify this transaction."
    }
  }
}

enum RestoreOutcome {
  case restored
  case notFound
  case failed(String)

  var code: Int32 {
    switch self {
    case .restored: return 0
    case .notFound: return 1
    case .failed: return -1
    }
  }

  var message: String {
    switch self {
    case .restored:
      return "ChibaReader Pro has been restored."
    case .notFound:
      return "No previous Pro purchase was found for this Apple Account."
    case .failed(let detail):
      return detail
    }
  }
}

@MainActor
@Observable
final class StoreManager {
  static let shared = StoreManager()
  static let proProductID = "dev.chibareader.app.pro_unlock"
  static let freeBookLimit = 10
  nonisolated static let cacheKey = "chiba.pro_unlocked"

  private(set) var isPro: Bool
  private(set) var product: Product?
  private(set) var isLoadingProduct = false
  private(set) var isPurchasing = false
  private(set) var isRestoring = false

  var alertTitle: String?
  var alertMessage: String?

  /// Future CloudKit sync hook (omitted from v1.0 UI until sync is implemented).
  var isCloudSyncAllowed: Bool { isPro }

  private var updatesTask: Task<Void, Never>?
  private var started = false
  private var statusCallback: ChibaProStatusCallback?

  private init() {
    self.isPro = UserDefaults.standard.bool(forKey: Self.cacheKey)
  }

  func setStatusCallback(_ callback: ChibaProStatusCallback?) {
    statusCallback = callback
    callback?(isPro)
  }

  func start() {
    guard !started else { return }
    started = true
    updatesTask = Task { [weak self] in
      await self?.listenForTransactions()
    }
    Task { [weak self] in
      await self?.refreshEntitlements()
      await self?.loadProduct()
    }
  }

  func loadProduct() async {
    guard !isLoadingProduct else { return }
    isLoadingProduct = true
    defer { isLoadingProduct = false }
    do {
      let products = try await Product.products(for: [Self.proProductID])
      product = products.first
    } catch {
      // Price retry stays available on the paywall sheet.
    }
  }

  func refreshEntitlements() async {
    var entitled = false
    for await result in Transaction.currentEntitlements {
      guard let transaction = try? checkVerified(result) else { continue }
      if transaction.productID == Self.proProductID && transaction.revocationDate == nil {
        entitled = true
      }
    }
    setPro(entitled)
  }

  @discardableResult
  func purchase() async -> Bool {
    guard !isPurchasing else { return false }
    if product == nil {
      await loadProduct()
    }
    guard let product else {
      alertTitle = "Unavailable"
      alertMessage = "Unable to load product pricing from the App Store right now. Please try again shortly."
      return false
    }

    isPurchasing = true
    defer { isPurchasing = false }

    do {
      let result = try await product.purchase()
      switch result {
      case .success(let verification):
        let transaction = try checkVerified(verification)
        setPro(transaction.revocationDate == nil)
        await transaction.finish()
        return isPro
      case .userCancelled:
        return false
      case .pending:
        alertTitle = "Purchase Pending"
        alertMessage = "Your purchase is waiting for approval."
        return false
      @unknown default:
        alertTitle = "Purchase Failed"
        alertMessage = "An unexpected StoreKit response occurred. Please try again."
        return false
      }
    } catch {
      alertTitle = "Purchase Failed"
      alertMessage = error.localizedDescription
      return false
    }
  }

  func restorePurchases() async -> RestoreOutcome {
    guard !isRestoring else {
      return isPro ? .restored : .notFound
    }
    isRestoring = true
    defer { isRestoring = false }

    do {
      try await AppStore.sync()
      await refreshEntitlements()
      return isPro ? .restored : .notFound
    } catch {
      return .failed(error.localizedDescription)
    }
  }

  private func listenForTransactions() async {
    for await result in Transaction.updates {
      guard let transaction = try? checkVerified(result) else { continue }
      if transaction.productID == Self.proProductID {
        setPro(transaction.revocationDate == nil)
      }
      await transaction.finish()
    }
  }

  private func setPro(_ entitled: Bool) {
    let changed = isPro != entitled
    isPro = entitled
    UserDefaults.standard.set(entitled, forKey: Self.cacheKey)
    if changed {
      statusCallback?(entitled)
    }
  }

  private func checkVerified<T>(_ result: VerificationResult<T>) throws -> T {
    switch result {
    case .unverified:
      throw ChibaStoreError.failedVerification
    case .verified(let signedType):
      return signedType
    }
  }
}

final class ChibaPaywallHostingController: UIHostingController<ProUpgradeSheet> {}

typealias ChibaProStatusCallback = @convention(c) (Bool) -> Void
typealias ChibaRestoreCallback = @convention(c) (Int32, UnsafePointer<CChar>?) -> Void

@_cdecl("chiba_store_init")
func chiba_store_init(_ callback: ChibaProStatusCallback?) {
  Task { @MainActor in
    StoreManager.shared.setStatusCallback(callback)
    StoreManager.shared.start()
  }
}

@_cdecl("chiba_store_is_pro")
func chiba_store_is_pro() -> Bool {
  UserDefaults.standard.bool(forKey: StoreManager.cacheKey)
}

@_cdecl("chiba_store_present_paywall")
func chiba_store_present_paywall() {
  Task { @MainActor in
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let activeScene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
    let keyWindow = activeScene?.windows.first(where: { $0.isKeyWindow }) ?? activeScene?.windows.first
    guard var top = keyWindow?.rootViewController else { return }
    while let presented = top.presentedViewController {
      if presented is ChibaPaywallHostingController { return }
      top = presented
    }
    let sheet = ChibaPaywallHostingController(rootView: ProUpgradeSheet(store: StoreManager.shared))
    sheet.modalPresentationStyle = .pageSheet
    top.present(sheet, animated: true)
  }
}

@_cdecl("chiba_store_restore")
func chiba_store_restore(_ callback: ChibaRestoreCallback?) {
  Task { @MainActor in
    let outcome = await StoreManager.shared.restorePurchases()
    outcome.message.withCString { ptr in
      callback?(outcome.code, ptr)
    }
  }
}
