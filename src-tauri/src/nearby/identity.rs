//! The certificate is pinned by DER digest. The private key is not stored in
//! SQLite, configuration exports or the webview. DPAPI scopes it to the Windows user.
use super::protocol::{hash, is_private};
use anyhow::{ensure, Context, Result};
use std::{
    fs,
    io::Write,
    net::{IpAddr, Ipv4Addr},
    path::Path,
    sync::Arc,
};
use tokio_rustls::{
    rustls::{
        pki_types::{CertificateDer, PrivatePkcs8KeyDer},
        ServerConfig,
    },
    TlsAcceptor,
};
use zeroize::{Zeroize, Zeroizing};

#[cfg_attr(test, derive(Clone))]
pub(super) struct Identity {
    pub fingerprint: String,
    pub tls: TlsAcceptor,
    #[cfg(test)]
    pub der: Vec<u8>,
}

#[cfg(windows)]
fn dpapi(input: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into()?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: input remains borrowed until the call returns. DPAPI allocates the
    // output with LocalAlloc. Copy exactly the returned length then clear and free it.
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        ensure!(ok != 0 && !out.pbData.is_null(), "DPAPI");
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let result = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}

#[cfg(not(windows))]
fn dpapi(_: &[u8], _: bool) -> Result<Zeroizing<Vec<u8>>> {
    anyhow::bail!("Windows required")
}

fn make() -> Result<(Vec<u8>, Zeroizing<Vec<u8>>)> {
    let generated = rcgen::generate_simple_self_signed(vec!["kava.local".into()])?;
    let der = generated.cert.der().to_vec();
    Ok((der, Zeroizing::new(generated.signing_key.serialize_der())))
}

fn configure(cert: Vec<u8>, key: Zeroizing<Vec<u8>>) -> Result<Identity> {
    use tokio_rustls::rustls::crypto::aws_lc_rs;
    let mut config = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(cert.clone())],
            PrivatePkcs8KeyDer::from(key.to_vec()).into(),
        )?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Identity {
        fingerprint: hash(&cert),
        tls: TlsAcceptor::from(Arc::new(config)),
        #[cfg(test)]
        der: cert,
    })
}

pub(super) fn load(root: &Path) -> Result<Identity> {
    open(root, true)
}

pub(super) fn existing(root: &Path) -> Result<Identity> {
    open(root, false)
}

fn open(root: &Path, create: bool) -> Result<Identity> {
    let dir = root.join("nearby");
    ensure!(!dir.is_symlink(), "Invalid identity directory");
    if create {
        fs::create_dir_all(&dir)?;
    }
    let path = dir.join("identity-v1.bin");
    ensure!(!path.is_symlink(), "Invalid identity path");
    if path.try_exists()? {
        ensure!(path.metadata()?.len() < 64 * 1024, "Invalid identity");
        let bytes = dpapi(&fs::read(&path)?, false)?;
        let len = u32::from_be_bytes(bytes.get(..4).context("Header")?.try_into()?) as usize;
        let der = bytes.get(4..4 + len).context("Certificate")?.to_vec();
        return configure(der, Zeroizing::new(bytes[4 + len..].to_vec()));
    }
    ensure!(create, "No saved identity");
    let (der, key) = make()?;
    let mut combined = Zeroizing::new(Vec::with_capacity(4 + der.len() + key.len()));
    combined.extend_from_slice(&(der.len() as u32).to_be_bytes());
    combined.extend_from_slice(&der);
    combined.extend_from_slice(&key);
    let protected = dpapi(&combined, true)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&protected)?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(&path)?;
    configure(der, key)
}

pub(super) fn reset(root: &Path) -> Result<()> {
    let dir = root.join("nearby");
    let path = dir.join("identity-v1.bin");
    ensure!(
        !dir.is_symlink() && !path.is_symlink(),
        "Invalid identity path"
    );
    if path.try_exists()? {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub(super) fn emulator() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os("KAVA_TEST_DATA_DIR").is_some_and(|p| Path::new(&p).is_absolute())
        && std::env::var("KAVA_NEARBY_EMULATOR").as_deref() == Ok("1")
}

// Discovery advertises only the chosen interface and a new opaque alias each
// time sharing starts. It never supplies the pin, an invitation or a credential.
pub(super) struct Advertisement(mdns_sd::ServiceDaemon, String);

impl Advertisement {
    pub fn start(address: Ipv4Addr, port: u16) -> Option<Self> {
        use mdns_sd::{IfKind, ServiceDaemon, ServiceInfo};
        if !is_private(address) {
            return None;
        }
        let alias = format!("Kava-{}", &super::protocol::fresh_id()[..8]);
        let host = format!("{alias}.local.");
        let service = ServiceInfo::new(
            "_kava._tcp.local.",
            &alias,
            &host,
            IpAddr::V4(address),
            port,
            None,
        )
        .ok()?;
        let name = service.get_fullname().to_owned();
        let publisher = Self(ServiceDaemon::new().ok()?, name);
        publisher.0.disable_interface(IfKind::All).ok()?;
        publisher
            .0
            .enable_interface(IfKind::Addr(address.into()))
            .ok()?;
        publisher.0.register(service).ok()?;
        Some(publisher)
    }
}

impl Drop for Advertisement {
    fn drop(&mut self) {
        let _ = self.0.unregister(&self.1);
        let _ = self.0.shutdown();
    }
}

#[cfg(test)]
pub(super) fn temporary() -> Identity {
    let (cert, key) = make().unwrap();
    configure(cert, key).unwrap()
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn autostart_cannot_replace_a_missing_or_damaged_identity() {
        let root = tempfile::tempdir().unwrap();
        assert!(existing(root.path()).is_err());
        assert!(!root.path().join("nearby").exists());
        let original = load(root.path()).unwrap();
        assert_eq!(
            original.fingerprint,
            existing(root.path()).unwrap().fingerprint
        );
        let file = root.path().join("nearby/identity-v1.bin");
        fs::write(&file, b"damaged").unwrap();
        assert!(existing(root.path()).is_err());
        assert_eq!(fs::read(file).unwrap(), b"damaged");
    }

    #[test]
    fn identity_is_stable_protected_and_can_be_rotated() {
        let root = tempfile::tempdir().unwrap();
        let first = load(root.path()).unwrap();
        let saved = fs::read(root.path().join("nearby/identity-v1.bin")).unwrap();
        assert!(!saved.windows(first.der.len()).any(|part| part == first.der));
        assert_eq!(first.fingerprint, load(root.path()).unwrap().fingerprint);
        reset(root.path()).unwrap();
        assert_ne!(first.fingerprint, load(root.path()).unwrap().fingerprint);
    }
}
