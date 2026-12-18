// Server code writes person-visible text in the reader's language (coreApi 1.12.0); the core binds
// that host in production. Specs read English unless one binds another language itself.
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'

bindTestReaderLocale('en')
