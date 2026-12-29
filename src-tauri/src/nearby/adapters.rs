//! Order local endpoints for the pairing screen. Reading the OS routing table
//! needs no Internet access. Never choose a virtual interface automatically.
use super::{identity, protocol::is_private};
use serde::{Deserialize, Serialize};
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
    #[serde(skip)]
    index: Option<u32>,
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
            index: None,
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
                index: iface.index,
                kind: if iface.is_p2p() { Kind::Virtual } else { kind },
                cost,
            })
        })
        .collect();
    ranked(items)
}

// Stored locally only. Prefer the last chosen address, but allow a renewed
// DHCP lease on that same Windows network and adapter.
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Endpoint {
    pub address: Ipv4Addr,
    pub network: Option<String>,
}

fn choose(
    items: &[Adapter],
    profiles: &HashMap<u32, String>,
    requested: Option<Ipv4Addr>,
    previous: Option<&Endpoint>,
) -> Option<Endpoint> {
    items
        .iter()
        .filter_map(|item| {
            let network = match item.kind {
                Kind::Wifi | Kind::Ethernet => item.index.and_then(|i| profiles.get(&i)),
                _ => None,
            };
            if let Some(address) = requested {
                if address != item.address {
                    return None;
                }
            } else if network.is_none() || previous.is_some_and(|p| p.network.as_ref() != network) {
                return None;
            }
            Some(Endpoint {
                address: item.address,
                network: network.cloned(),
            })
        })
        .min_by_key(|item| previous.is_some_and(|p| p.address != item.address))
}

pub(super) fn endpoint(
    requested: Option<Ipv4Addr>,
    previous: Option<&Endpoint>,
) -> Option<Endpoint> {
    if identity::emulator() {
        let network = Some("isolated".to_owned());
        return (requested == Some(Ipv4Addr::LOCALHOST)
            || (requested.is_none() && previous.is_none_or(|p| p.network == network)))
        .then_some(Endpoint {
            address: Ipv4Addr::LOCALHOST,
            network,
        });
    }
    let items = interfaces();
    if items.is_empty() {
        return None;
    }
    #[cfg(windows)]
    let profiles = network_profiles().unwrap_or_default();
    #[cfg(not(windows))]
    let profiles = HashMap::new();
    choose(&items, &profiles, requested, previous)
}

#[cfg(windows)]
fn network_profiles() -> windows::core::Result<HashMap<u32, String>> {
    use windows::Win32::{
        Networking::NetworkListManager::{INetworkListManager, NetworkListManager},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
        },
    };
    use windows_sys::Win32::NetworkManagement::{
        IpHelper::{ConvertInterfaceGuidToLuid, ConvertInterfaceLuidToIndex},
        Ndis::NET_LUID_LH,
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: Only constructed after successful initialization on this thread.
            unsafe { CoUninitialize() };
        }
    }

    let mut profiles = HashMap::new();
    // SAFETY: This function is synchronous on a blocking worker. All COM
    // references are dropped on that thread before the apartment guard.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _guard = Apartment;
        let manager: INetworkListManager = CoCreateInstance(&NetworkListManager, None, CLSCTX_ALL)?;
        let connections = manager.GetNetworkConnections()?;
        loop {
            let mut next = [None];
            connections.Next(&mut next, None)?;
            let Some(connection) = next[0].take() else {
                break;
            };
            let (Ok(adapter), Ok(network)) = (
                connection.GetAdapterId(),
                connection.GetNetwork().and_then(|n| n.GetNetworkId()),
            ) else {
                continue;
            };
            let guid = windows_sys::core::GUID::from_u128(adapter.to_u128());
            let mut luid = NET_LUID_LH::default();
            let mut index = 0;
            if network.to_u128() != 0
                && ConvertInterfaceGuidToLuid(&guid, &mut luid) == 0
                && ConvertInterfaceLuidToIndex(&luid, &mut index) == 0
            {
                // No Wi-Fi name, MAC address or raw profile identifier in the registry.
                let key = super::protocol::hash(format!("Kava LAN v1/{network:?}/{adapter:?}"));
                profiles.insert(index, key);
            }
        }
    }
    Ok(profiles)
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
            index: Some(1),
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

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a Windows PC on an identified physical LAN with a private IPv4 address"]
    fn autostart_resolves_the_same_windows_profile_without_opening_a_listener() {
        assert!(!identity::emulator());
        let first = endpoint(None, None).expect("No physical LAN profile");
        assert!(first
            .network
            .as_ref()
            .is_some_and(|key| super::super::protocol::digest_ok(key)));
        let again = endpoint(None, Some(&first)).expect("Profile not recovered");
        assert!(first.network == again.network && first.address == again.address);
    }

    #[test]
    fn autostart_needs_a_recognised_physical_network_and_preserves_manual_choices() {
        let vpn = item("172.22.16.1", Kind::Virtual, Some(1));
        let unidentified = item("192.168.10.2", Kind::Other, None);
        let wifi = item("192.168.20.2", Kind::Wifi, Some(20));
        let profiles = HashMap::from([(1, "home".to_owned())]);
        let items = [vpn, unidentified, wifi];
        assert!(choose(&items[..2], &profiles, None, None).is_none());
        assert!(choose(&items, &HashMap::new(), None, None).is_none());
        assert_eq!(
            choose(&items, &profiles, None, None).unwrap().address,
            items[2].address
        );
        let manual = choose(&items, &profiles, Some(items[0].address), None).unwrap();
        assert_eq!(manual.address, items[0].address);
        assert!(manual.network.is_none());
        assert!(choose(&items, &profiles, None, Some(&manual)).is_none());
        assert!(choose(
            &items,
            &profiles,
            Some("192.168.1.99".parse().unwrap()),
            None
        )
        .is_none());
    }

    #[test]
    fn autostart_keeps_the_preferred_lan_and_alias_after_dhcp_and_never_switches_silently() {
        let mut work = item("10.0.0.20", Kind::Ethernet, Some(1));
        work.index = Some(2);
        let items = [
            work,
            item("192.168.1.5", Kind::Wifi, Some(4)),
            item("192.168.1.7", Kind::Wifi, Some(4)),
        ];
        let profiles = HashMap::from([(1, "home".to_owned()), (2, "work".to_owned())]);
        let previous = choose(&items, &profiles, Some(items[2].address), None).unwrap();
        let found = choose(&items, &profiles, None, Some(&previous)).unwrap();
        assert_eq!(found.address, items[2].address);
        assert_eq!(
            choose(&items[..2], &profiles, None, Some(&previous))
                .unwrap()
                .address,
            items[1].address
        );
        assert!(choose(&items[..1], &profiles, None, Some(&previous)).is_none());
        assert!(choose(
            &items,
            &HashMap::from([(1, "hotel".to_owned())]),
            None,
            Some(&previous)
        )
        .is_none());
        assert!(choose(&[], &profiles, None, Some(&previous)).is_none());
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
