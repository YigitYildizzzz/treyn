import Foundation

/// Whether the provider connections — Gmail, Booking.com, Trip.com — are listed at all.
///
/// Off until one of them works. Labelled honestly, they were still a list of things the
/// app cannot do yet, and App Review reads "Coming soon" as an unfinished app.
nonisolated enum ProviderConnections {
    static let shown = false
}
