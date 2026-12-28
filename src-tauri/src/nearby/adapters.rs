//! Order local endpoints for the pairing screen. Reading the OS routing table
//! needs no Internet access. Only an explicit Start or Rebind opens a listener.
use super::{identity, protocol::is_private};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr},
};

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Wifi,
    Ethernet,
    Virtual,
    Other,
}

#[derive(Serialize)]
pub(super) struct Adapter {
    pub address: Ipv4Addr,
    name: String,
    kind: Kind,
    // Cost of a default route through this adapter, when one exists.
    #[serde(skip)]
    cost: Option<u32>,
}

fn ranked(mut items: Vec<Adapter>) -> Vec<Adapter> {
    items.retain(|item| is_private(item.address));
    // A VPN can own the cheapest route; the phone is usually reachable
    // through a physical LAN. A LAN with no Internet gateway works too.
    items.sort_unstable_by_key(|item| {
        let group = match item.kind {
            Kind::Wifi | Kind::Ethernet => 0,
            Kind::Other => 1,
            Kind::Virtual => 2,
        };
        (
            group,
            item.cost.unwrap_or(u32::MAX),
            item.kind != Kind::Wifi,
            item.address,
        )
    });
    let mut seen = HashSet::new();
    items.retain(|item| seen.insert(item.address));
    items
}

pub(super) fn interfaces() -> Vec<Adapter> {
    if identity::emulator() {
        return vec![Adapter {
            address: Ipv4Addr::LOCALHOST,
            name: String::new(),
            kind: Kind::Other,
            cost: None,
        }];
    }
    let routes = default_routes();
    let items = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| {
            let IpAddr::V4(address) = iface.ip() else {
                return None;
            };
            if !iface.is_oper_up() || !is_private(address) {
                return None;
            }
            let (kind, cost) = details(iface.index, &routes);
            Some(Adapter {
                address,
                name: super::protocol::public_text(&iface.name, 64),
                kind: if iface.is_p2p() { Kind::Virtual } else { kind },
                cost,
            })
        })
        .collect();
    ranked(items)
}

#[cfg(windows)]
fn default_routes() -> HashMap<u32, u32> {
    use windows_sys::Win32::{
        NetworkManagement::IpHelper::{
            FreeMibTable, GetIpForwardTable2, MIB_IPFORWARD_ROW2, MIB_IPFORWARD_TABLE2,
        },
        Networking::WinSock::AF_INET,
    };

    let mut routes = HashMap::<u32, u32>::new();
    let mut table: *mut MIB_IPFORWARD_TABLE2 = std::ptr::null_mut();
    // SAFETY: Windows initializes the pointer on success and owns a contiguous
    // array of NumEntries rows. Copy only integers before releasing the table.
    unsafe {
        if GetIpForwardTable2(AF_INET, &mut table) != 0 || table.is_null() {
            return routes;
        }
        let rows = std::slice::from_raw_parts(
            std::ptr::addr_of!((*table).Table).cast::<MIB_IPFORWARD_ROW2>(),
            (*table).NumEntries as usize,
        );
        for row in rows {
            if row.DestinationPrefix.PrefixLength == 0 && row.ValidLifetime != 0 {
                routes
                    .entry(row.InterfaceIndex)
                    .and_modify(|cost| *cost = (*cost).min(row.Metric))
                    .or_insert(row.Metric);
            }
        }
        FreeMibTable(table.cast());
    }
    routes
}

#[cfg(windows)]
fn details(index: Option<u32>, routes: &HashMap<u32, u32>) -> (Kind, Option<u32>) {
    use windows_sys::Win32::{
        NetworkManagement::IpHelper::{
            GetIfEntry2, GetIpInterfaceEntry, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211,
            MIB_IF_ROW2, MIB_IPINTERFACE_ROW,
        },
        Networking::WinSock::AF_INET,
    };

    let Some(index) = index else {
        return (Kind::Other, None);
    };
    let mut row = MIB_IF_ROW2 {
        InterfaceIndex: index,
        ..Default::default()
    };
    // SAFETY: initialized rows select the interface by index, not by LUID.
    let kind = if unsafe { GetIfEntry2(&mut row) } != 0 {
        Kind::Other
    } else if row.InterfaceAndOperStatusFlags._bitfield & 1 == 0 {
        // HardwareInterface is the first bit in MIB_IF_ROW2. Checking just
        // the Ethernet type would also match Hyper-V's virtual Ethernet.
        Kind::Virtual
    } else {
        match row.Type {
            IF_TYPE_IEEE80211 => Kind::Wifi,
            IF_TYPE_ETHERNET_CSMACD => Kind::Ethernet,
            _ => Kind::Other,
        }
    };
    let cost = routes.get(&index).map(|offset| {
        let mut ip = MIB_IPINTERFACE_ROW {
            Family: AF_INET,
            InterfaceIndex: index,
            ..Default::default()
        };
        // SAFETY: ip is a writable IPv4 row with a valid interface index.
        if unsafe { GetIpInterfaceEntry(&mut ip) } == 0 {
            offset.saturating_add(ip.Metric)
        } else {
            *offset
        }
    });
    (kind, cost)
}

#[cfg(not(windows))]
fn default_routes() -> HashMap<u32, u32> {
    HashMap::new()
}

#[cfg(not(windows))]
fn details(_: Option<u32>, _: &HashMap<u32, u32>) -> (Kind, Option<u32>) {
    (Kind::Other, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(address: &str, kind: Kind, cost: Option<u32>) -> Adapter {
        Adapter {
            address: address.parse().unwrap(),
            name: String::new(),
            kind,
            cost,
        }
    }

    fn order(items: Vec<Adapter>) -> Vec<String> {
        ranked(items)
            .iter()
            .map(|n| n.address.to_string())
            .collect()
    }

    #[test]
    fn wsl_and_vpn_addresses_do_not_outrank_the_physical_lan() {
        let items = vec![
            item("10.0.0.2", Kind::Virtual, Some(1)),
            item("172.24.16.1", Kind::Virtual, None),
            item("192.168.7.20", Kind::Wifi, Some(35)),
        ];
        assert_eq!(order(items), ["192.168.7.20", "10.0.0.2", "172.24.16.1"]);
    }

    #[test]
    fn ethernet_on_a_172_network_can_be_the_right_choice_even_without_internet() {
        assert_eq!(
            order(vec![
                item("10.1.2.1", Kind::Virtual, Some(1)),
                item("172.20.8.7", Kind::Ethernet, None),
            ]),
            ["172.20.8.7", "10.1.2.1"]
        );
    }

    #[test]
    fn route_cost_decides_between_active_lans_and_aliases_remain_selectable() {
        assert_eq!(
            order(vec![
                item("192.168.8.9", Kind::Ethernet, Some(15)),
                item("192.168.8.9", Kind::Virtual, None),
                item("10.0.0.3", Kind::Wifi, Some(50)),
                item("10.0.0.2", Kind::Ethernet, None),
            ]),
            ["192.168.8.9", "10.0.0.3", "10.0.0.2"]
        );
    }

    #[test]
    fn remaining_private_networks_are_offered_without_a_public_or_loopback_address() {
        assert_eq!(
            order(vec![
                item("127.0.0.1", Kind::Wifi, Some(1)),
                item("169.254.1.1", Kind::Ethernet, None),
                item("203.0.113.1", Kind::Wifi, Some(2)),
                item("172.32.0.1", Kind::Ethernet, Some(1)),
                item("192.168.88.1", Kind::Virtual, None),
            ]),
            ["192.168.88.1"]
        );
    }
}
