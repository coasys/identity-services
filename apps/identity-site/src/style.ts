// The look of every page, as a side-effect import: the tokens and the light and dark theme
// (`theme.css`), then the rules for headings, buttons, fields, the word grid and the QR code
// (`identity.css`), then what this site adds (`page.css`). The site owns all three: nothing is
// built from another package, and the order is the cascade.
import './theme.css';
import './identity.css';
import './page.css';
