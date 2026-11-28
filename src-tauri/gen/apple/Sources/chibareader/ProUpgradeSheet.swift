import StoreKit
import SwiftUI

struct ProUpgradeSheet: View {
  @Bindable var store: StoreManager
  @Environment(\.dismiss) private var dismiss

  private var showingAlert: Binding<Bool> {
    Binding(
      get: { store.alertMessage != nil },
      set: { shown in
        if !shown {
          store.alertTitle = nil
          store.alertMessage = nil
        }
      }
    )
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 24) {
          VStack(spacing: 12) {
            Image(systemName: "books.vertical.fill")
              .font(.system(size: 48))
              .foregroundStyle(.tint)
              .padding(.top, 12)

            Text("ChibaReader Pro")
              .font(.largeTitle.weight(.bold))

            Text("One-time purchase. No subscriptions.")
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          .multilineTextAlignment(.center)

          VStack(alignment: .leading, spacing: 16) {
            BenefitRow(
              icon: "infinity",
              title: "Unlimited Books",
              detail: "Store and read as many DRM-free EPUBs and PDFs as you like, beyond the \(StoreManager.freeBookLimit)-book free library."
            )
            BenefitRow(
              icon: "lock.shield",
              title: "Private & Offline",
              detail: "Zero accounts, zero tracking. Your entire library stays on your device."
            )
          }
          .padding(20)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 16, style: .continuous))

          VStack(spacing: 12) {
            if store.isPro {
              Label("ChibaReader Pro Active", systemImage: "checkmark.seal.fill")
                .font(.headline)
                .foregroundStyle(.green)
                .padding(.vertical, 6)

              Button("Done") {
                dismiss()
              }
              .buttonStyle(.borderedProminent)
              .controlSize(.large)
              .frame(maxWidth: .infinity)
            } else if let product = store.product {
              Button {
                Task {
                  if await store.purchase() {
                    dismiss()
                  }
                }
              } label: {
                HStack(spacing: 8) {
                  if store.isPurchasing {
                    ProgressView()
                      .controlSize(.small)
                  }
                  Text(store.isPurchasing ? "Purchasing…" : "Unlock Pro — \(product.displayPrice)")
                    .fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
              }
              .buttonStyle(.borderedProminent)
              .controlSize(.large)
              .disabled(store.isPurchasing || store.isRestoring)
            } else if store.isLoadingProduct {
              HStack(spacing: 10) {
                ProgressView()
                Text("Loading price…")
                  .foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity)
              .padding(.vertical, 12)
            } else {
              Button("Retry Loading Price") {
                Task { await store.loadProduct() }
              }
              .buttonStyle(.borderedProminent)
              .controlSize(.large)
              .frame(maxWidth: .infinity)
            }

            Button {
              Task {
                let outcome = await store.restorePurchases()
                store.alertTitle = outcome.code == 0 ? "Purchases Restored" : "Restore Purchases"
                store.alertMessage = outcome.message
              }
            } label: {
              HStack(spacing: 8) {
                if store.isRestoring {
                  ProgressView()
                    .controlSize(.small)
                }
                Text(store.isRestoring ? "Restoring…" : "Restore Purchases")
              }
              .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(store.isPurchasing || store.isRestoring)
          }
        }
        .padding(24)
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") {
            dismiss()
          }
        }
      }
      .alert(store.alertTitle ?? "StoreKit", isPresented: showingAlert) {
        Button("OK", role: .cancel) {
          if store.isPro {
            dismiss()
          }
        }
      } message: {
        Text(store.alertMessage ?? "")
      }
      .task {
        if store.product == nil {
          await store.loadProduct()
        }
      }
    }
    .tint(Color(red: 1.0, green: 0.18, blue: 0.53))
  }
}

private struct BenefitRow: View {
  let icon: String
  let title: String
  let detail: String

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      Image(systemName: icon)
        .font(.title3.weight(.semibold))
        .foregroundStyle(.tint)
        .frame(width: 28)
      VStack(alignment: .leading, spacing: 3) {
        Text(title)
          .font(.headline)
        Text(detail)
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
    }
  }
}
