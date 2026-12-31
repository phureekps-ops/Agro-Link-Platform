import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            // หน้าเว็บอยู่ในพื้นที่ปลอดภัยเสมอ ไม่ทับแถบเวลาและขีดด้านล่างของเครื่อง
            ZStack {
                Color.white.ignoresSafeArea()
                CapacitorView().ignoresSafeArea(.keyboard)
            }
                .preferredColorScheme(.light)
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
