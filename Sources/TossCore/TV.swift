import Foundation

public struct TV: Identifiable, Hashable, Sendable {
    public enum Kind: Sendable { case fire, android, unknown }
    public var id: String
    public var name: String
    /// Network address. Missing for devices ADB already knows, such as USB.
    public var host: String?
    public var kind: Kind

    public init(id: String, name: String, host: String? = nil, kind: Kind = .unknown) {
        self.id = id
        self.name = name
        self.host = host
        self.kind = kind
    }
}

/// Where each TV was when it was chosen.
///
/// A name on the network proves nothing: another device could borrow it and use this Mac's approval to get into the
/// real TV. So a known name at a new address isn't connected to until the person says it's theirs.
public struct Homes: Sendable, Equatable {
    public private(set) var places: [String: String]
    public init(_ places: [String: String] = [:]) { self.places = places }

    public subscript(id: String) -> String? {
        get { places[id] }
        set { places[id] = newValue }
    }

    private static let cable = ""

    /// Devices without an address are remembered as well, so nothing on the network can pass for one.
    public mutating func remember(_ tv: TV) { places[tv.id] = tv.host ?? Self.cable }

    /// The new address, if a TV isn't where it was.
    public func moved(_ tv: TV?) -> String? {
        guard let tv, let host = tv.host, let home = places[tv.id], home != host else { return nil }
        return host
    }

    /// Any device can use any name. Ones with the same name stay apart, and the one that was chosen keeps it.
    public func arrange(_ tvs: [TV], besides serials: some Sequence<String> = []) -> [TV] {
        let isHome = { (tv: TV) in tv.host != nil && places[tv.id] == tv.host }
        var taken = Set(serials)
        return (tvs.filter(isHome) + tvs.filter { !isHome($0) }).map { tv in
            var tv = tv
            if !isHome(tv), let host = tv.host, case let other = "\(tv.id) (\(host))",
               taken.contains(tv.id) || places[tv.id] == Self.cable || places[other] != nil {
                tv.id = other
                tv.name += " (\(host))"
            }
            taken.insert(tv.id)
            return tv
        }
    }
}
