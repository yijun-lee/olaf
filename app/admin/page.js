import { Workspace } from '../../components/workspace'

export default function AdminPage() {
  return <Workspace role="admin" initialChainEnabled={Boolean(process.env.OLAF_CHAIN_RPC)} />
}
