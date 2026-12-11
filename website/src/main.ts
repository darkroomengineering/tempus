// Entry for the Tempus landing page. Import order is frame order of setup:
// the idle controller and scroll source first, then the instrument and demos.
import './loop'
import './scroll'
import './frame'
import { demos } from './demos'

demos()
