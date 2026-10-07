import MapKit
import SwiftUI
import UIKit

/// A real map for the year's book: Apple's map of the route's part of the world, taken once
/// as an image, with the route drawn over it.
///
/// A live map cannot go into a PDF — `ImageRenderer` draws a map view as an empty box — so
/// the book asks MapKit for a snapshot instead, light and muted as a printed page wants,
/// with no points of interest competing with the route. Without a connection there are no
/// map tiles, and the book falls back to the drawn route alone rather than to nothing.
enum BookMap {
    /// The route's navy and the white ring that keeps a dot legible over a busy map.
    private static let ink = UIColor(Color(hex: 0x17365E))

    static func image(for summary: TravelSummary, size: CGSize) async -> UIImage? {
        let places = summary.places
        guard !places.isEmpty else { return nil }

        let configuration = MKStandardMapConfiguration(emphasisStyle: .muted)
        configuration.pointOfInterestFilter = .excludingAll
        let options = MKMapSnapshotter.Options()
        options.preferredConfiguration = configuration
        options.region = region(around: places)
        options.size = size
        // Three times the page's points: sharp when printed, not only on screen.
        options.scale = 3
        options.traitCollection = UITraitCollection(userInterfaceStyle: .light)

        guard let snapshot = try? await MKMapSnapshotter(options: options).start() else { return nil }

        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            snapshot.image.draw(at: .zero)
            let cg = context.cgContext

            // Bowed a little, as on the share card, so legs between the same two places stay
            // apart.
            cg.setStrokeColor(ink.withAlphaComponent(0.8).cgColor)
            cg.setLineWidth(1.4)
            cg.setLineCap(.round)
            for leg in summary.legs {
                let a = snapshot.point(for: leg.from.coordinate)
                let b = snapshot.point(for: leg.to.coordinate)
                let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
                let control = CGPoint(x: mid.x - (b.y - a.y) * 0.18, y: mid.y + (b.x - a.x) * 0.18)
                cg.move(to: a)
                cg.addQuadCurve(to: b, control: control)
                cg.strokePath()
            }

            for place in places {
                let point = snapshot.point(for: place.coordinate)
                let dot = CGRect(x: point.x - 3.5, y: point.y - 3.5, width: 7, height: 7)
                cg.setFillColor(UIColor.white.cgColor)
                cg.fillEllipse(in: dot.insetBy(dx: -1.5, dy: -1.5))
                cg.setFillColor(ink.cgColor)
                cg.fillEllipse(in: dot)
            }
        }
    }

    /// The places with a margin around them, and never closer than a region a city sits in
    /// comfortably: a weekend in one town still shows where in the world it was.
    private static func region(around places: [Place]) -> MKCoordinateRegion {
        let latitudes = places.map(\.latitude)
        let longitudes = places.map(\.longitude)
        let center = CLLocationCoordinate2D(
            latitude: (latitudes.max()! + latitudes.min()!) / 2,
            longitude: (longitudes.max()! + longitudes.min()!) / 2,
        )
        let span = MKCoordinateSpan(
            latitudeDelta: min(max((latitudes.max()! - latitudes.min()!) * 1.5, 3), 170),
            longitudeDelta: min(max((longitudes.max()! - longitudes.min()!) * 1.5, 3), 360),
        )
        return MKCoordinateRegion(center: center, span: span)
    }
}
