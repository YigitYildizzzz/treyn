import Foundation
import Network

/// Whether the phone has a connection, each time that changes.
nonisolated enum Connectivity {
    static func changes() -> AsyncStream<Bool> {
        AsyncStream { continuation in
            let monitor = NWPathMonitor()
            monitor.pathUpdateHandler = { path in continuation.yield(path.status == .satisfied) }
            continuation.onTermination = { _ in monitor.cancel() }
            monitor.start(queue: DispatchQueue(label: "app.treyn.connectivity"))
        }
    }
}
