import { Workspace } from '../../components/workspace'

export default function SellerPage() {
  return <Workspace role="seller" initialChainEnabled={Boolean(process.env.OLAF_CHAIN_RPC)} />
}
