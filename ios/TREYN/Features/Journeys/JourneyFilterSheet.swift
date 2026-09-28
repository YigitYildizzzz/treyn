import SwiftUI

/// Narrowing the archive: by year, transport, country, and how each trip was recorded.
///
/// A Plus feature, shown to everybody. A free account sees the same controls, disabled,
/// under a plain note saying what they would do — an offer that shows the thing is more
/// honest than a padlock over a blank.
struct JourneyFilterSheet: View {
    @Binding var filter: JourneyFilter
    let journeys: [Journey]
    let hasPlus: Bool
    /// After a plan is bought here, so the caller can refresh what the account holds.
    var onPlansClosed: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var draft: JourneyFilter
    @State private var showingPlans = false

    init(
        filter: Binding<JourneyFilter>,
        journeys: [Journey],
        hasPlus: Bool,
        onPlansClosed: @escaping () -> Void = {},
    ) {
        _filter = filter
        self.journeys = journeys
        self.hasPlus = hasPlus
        self.onPlansClosed = onPlansClosed
        _draft = State(initialValue: filter.wrappedValue)
    }

    /// Only values the archive actually has: a year with no trips is a filter that can
    /// only ever return nothing.
    private var years: [Int] {
        let calendar = Calendar.current
        return Array(Set(journeys.map { calendar.component(.year, from: $0.start) })).sorted(by: >)
    }

    private var modes: [TransportMode] {
        let used = Set(journeys.flatMap(\.modes))
        return TransportMode.allCases.filter { used.contains($0) }
    }

    private var countries: [String] {
        Array(Set(journeys.flatMap(\.countries)))
            .filter { !$0.isEmpty }
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    var body: some View {
        NavigationStack {
            Form {
                if !hasPlus {
                    Section {
                        VStack(alignment: .leading, spacing: Space.s) {
                            Text("Filters come with Plus")
                                .font(Type.bodyEmphasis)
                                .foregroundStyle(Palette.ink)
                            Text("Search stays free. Plus narrows the archive by year, transport, country and how each trip was recorded.")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("See plans") { showingPlans = true }
                                .buttonStyle(SecondaryButtonStyle())
                        }
                        .padding(.vertical, Space.xs)
                    }
                }

                Section {
                    Picker("Year", selection: $draft.year) {
                        Text("Any").tag(Int?.none)
                        ForEach(years, id: \.self) { Text(String($0)).tag(Int?.some($0)) }
                    }
                    Picker("Transport", selection: $draft.mode) {
                        Text("Any").tag(TransportMode?.none)
                        ForEach(modes) { Text($0.label).tag(TransportMode?.some($0)) }
                    }
                    Picker("Country", selection: $draft.country) {
                        Text("Any").tag(String?.none)
                        ForEach(countries, id: \.self) { Text($0).tag(String?.some($0)) }
                    }
                    Picker("Records", selection: $draft.records) {
                        Text("All").tag(JourneyFilter.Records.any)
                        Text("With a booking").tag(JourneyFilter.Records.documented)
                        Text("Added by hand").tag(JourneyFilter.Records.byHand)
                    }
                } footer: {
                    Text("A trip with a booking earns status. One added by hand is on your map but doesn't.")
                }
                .disabled(!hasPlus)
            }
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Apply") {
                        filter = draft
                        dismiss()
                    }
                    .fontWeight(.semibold)
                    .disabled(!hasPlus)
                }
                ToolbarItem(placement: .bottomBar) {
                    if hasPlus && draft.isActive {
                        Button("Clear all") { draft = JourneyFilter() }
                    }
                }
            }
            .sheet(isPresented: $showingPlans, onDismiss: onPlansClosed) {
                PlansView()
            }
        }
    }
}
