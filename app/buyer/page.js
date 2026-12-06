import { Workspace } from '../../components/workspace'

export default function BuyerPage() {
  return <Workspace role="buyer" initialChainEnabled={Boolean(process.env.OLAF_CHAIN_RPC)} />
}
