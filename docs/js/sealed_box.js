// Client-side GitHub Actions Secret encryption using libsodium Sealed Box

const LIBSODIUM_CDNS = [
  "https://cdn.jsdelivr.net/npm/libsodium-wrappers@0.7.15/+esm",
  "https://unpkg.com/libsodium-wrappers@0.7.15/+esm",
  "https://esm.sh/libsodium-wrappers@0.7.15"
];

let sodiumInstancePromise = null;

async function loadSodium() {
  if (sodiumInstancePromise) {
    return sodiumInstancePromise;
  }

  sodiumInstancePromise = (async () => {
    let lastError = null;
    for (const url of LIBSODIUM_CDNS) {
      try {
        const mod = await import(url);
        const sodium = mod.default || mod;
        if (sodium.ready) {
          await sodium.ready;
        }
        if (typeof sodium.crypto_box_seal === "function") {
          return sodium;
        }
      } catch (err) {
        lastError = err;
      }
    }
    sodiumInstancePromise = null;
    throw new Error(
      `无法加载加密组件 libsodium（可能是网络拦截）。请使用「复制 Secret JSON」手动粘贴到 GitHub Secrets。详情：${lastError?.message || "未知错误"}`
    );
  })();

  return sodiumInstancePromise;
}

export async function encryptSecretForGitHub(publicKeyBase64, secretPlaintext) {
  const sodium = await loadSodium();
  const binKey = sodium.from_base64(
    publicKeyBase64.trim(),
    sodium.base64_variants.ORIGINAL
  );
  const binSecret = sodium.from_string(secretPlaintext);
  const encryptedBytes = sodium.crypto_box_seal(binSecret, binKey);
  return sodium.to_base64(encryptedBytes, sodium.base64_variants.ORIGINAL);
}
