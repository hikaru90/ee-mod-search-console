import { InMemoryDfsStore } from './memory-store'
import { describeDfsStore } from './store-contract'

describeDfsStore('in memory', async () => new InMemoryDfsStore())
