// Local stub: upstream pdf.js (and its 13 MB pdf.js vendor bundle) is removed because PDF is
// out of scope. view.js imports this lazily only when a PDF is opened.
import { UnsupportedTypeError } from './view.js'

export const makePDF = async () => {
    throw new UnsupportedTypeError('PDF is not supported')
}
