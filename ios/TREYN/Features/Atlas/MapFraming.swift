import MapKit

extension MKCoordinateRegion {
    /// The places with a margin around them: every one on screen, as little else as can be.
    ///
    /// Never closer than a region a city sits in comfortably, so a weekend in one town still
    /// shows where in the world it was. And across the Pacific the short way: Tokyo and Los
    /// Angeles framed over the ocean between them, not over every continent but those two.
    init?(fitting places: [Place], margin: Double = 1.4) {
        let located = places.filter(\.isLocated)
        guard !located.isEmpty else { return nil }
        let latitudes = located.map(\.latitude)
        let straight = located.map(\.longitude)
        // The same longitudes with the western hemisphere carried on past 180°. Whichever
        // of the two is narrower is the way the trips actually went.
        let wrapped = straight.map { $0 < 0 ? $0 + 360 : $0 }
        let width = { (values: [Double]) in values.max()! - values.min()! }
        let longitudes = width(wrapped) < width(straight) ? wrapped : straight
        var longitude = (longitudes.max()! + longitudes.min()!) / 2
        if longitude > 180 { longitude -= 360 }
        self.init(
            center: CLLocationCoordinate2D(latitude: (latitudes.max()! + latitudes.min()!) / 2, longitude: longitude),
            span: MKCoordinateSpan(
                latitudeDelta: min(max(width(latitudes) * margin, 3), 170),
                longitudeDelta: min(max(width(longitudes) * margin, 3), 360),
            ),
        )
    }
}
