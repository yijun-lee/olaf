const connectDomain = "olaf-local/connect/v1";
const actionDomain = "olaf-local/action/v1";

export const roles = ["seller", "admin", "buyer"];
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

export function connectMessage(role, key, challenge) {
  return JSON.stringify([connectDomain, role, key, challenge]);
}

export function actionMessage({ role, key, type, payload, nonce, timestamp }) {
  return JSON.stringify([actionDomain, role, key, type, payload, nonce, timestamp]);
}
