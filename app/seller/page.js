import { Workspace } from '../../components/workspace'

export const dynamic = 'force-dynamic'

export default function SellerPage() {
  const phantomMode = process.env.OLAF_WALLET_MODE === 'phantom' || process.env.VERCEL === '1'
  return <Workspace role="seller" initialWalletMode={phantomMode ? 'phantom' : 'local'} />
}
