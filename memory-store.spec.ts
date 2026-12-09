import { InMemorySearchConsoleStore } from './memory-store'
import { describeSearchConsoleStore } from './store-contract'

describeSearchConsoleStore('in memory', async () => new InMemorySearchConsoleStore())
