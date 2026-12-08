import { Workspace } from '../../components/workspace'

export const dynamic = 'force-dynamic'

export default function BuyerPage() {
  const phantomMode = process.env.OLAF_WALLET_MODE === 'phantom' || process.env.VERCEL === '1'
  return <Workspace role="buyer" initialChainEnabled={phantomMode || Boolean(process.env.OLAF_CHAIN_RPC)} initialWalletMode={phantomMode ? 'phantom' : 'local'} />
}
