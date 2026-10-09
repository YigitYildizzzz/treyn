import SwiftUI

/// The airline of a flight added by hand: chosen from a list, typed only when it is not
/// on it — the same way a loyalty programme is chosen for a price.
struct AirlinePicker: View {
    /// The chosen airline's name, or empty for none.
    @Binding var selection: String
    /// True when the person chose to type an airline that is not listed.
    @Binding var isOther: Bool
    /// Called with the airline chosen, so the flight number can start with its code.
    var onChoose: (Airline) -> Void = { _ in }

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let results = Airline.matching(query)
        List {
            Section {
                ForEach(results) { airline in
                    Button {
                        selection = airline.name
                        isOther = false
                        onChoose(airline)
                        dismiss()
                    } label: {
                        row(airline.name, detail: airline.code, selected: !isOther && selection == airline.name)
                    }
                }
            }
            Section {
                Button {
                    selection = ""
                    isOther = true
                    dismiss()
                } label: {
                    row(String(localized: "Other airline"), detail: String(localized: "Type its name"), selected: isOther)
                }
            } footer: {
                if results.isEmpty {
                    Text("Nothing called “\(query)” in the list. Choose Other airline and type its name.")
                }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Airline or code")
        .navigationTitle("Airline")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ title: String, detail: String?, selected: Bool) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).foregroundStyle(Palette.ink)
                if let detail {
                    Text(detail).font(Type.caption).foregroundStyle(Palette.inkSecondary)
                }
            }
            Spacer()
            if selected {
                Image(systemName: "checkmark").foregroundStyle(Palette.navy)
            }
        }
        .contentShape(Rectangle())
    }
}
