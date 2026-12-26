# Changelog

## [0.0.13](https://github.com/aeron-playground/Opentrail/compare/v0.0.12...v0.0.13) (2026-12-26)


### Features

* **db:** add the wallet checks table ([#179](https://github.com/aeron-playground/Opentrail/issues/179)) ([1e70cc1](https://github.com/aeron-playground/Opentrail/commit/1e70cc1adb6dd661eeae585070fd85ee1cdbd4a5))
* **indexer:** find transactions that never reached us ([#181](https://github.com/aeron-playground/Opentrail/issues/181)) ([8b53d9e](https://github.com/aeron-playground/Opentrail/commit/8b53d9e6925ac0f394954792947a3212759c0872))
* **indexer:** read holdings and history from solana ([#180](https://github.com/aeron-playground/Opentrail/issues/180)) ([2b0b501](https://github.com/aeron-playground/Opentrail/commit/2b0b5010d5efe824bc8aa7a690b3c17c19414402))
* **indexer:** watch each wallet's usdc account too ([#182](https://github.com/aeron-playground/Opentrail/issues/182)) ([7e3545b](https://github.com/aeron-playground/Opentrail/commit/7e3545b357141ce10ccf99a0d49c9824afc2b2a3))

## [0.0.12](https://github.com/aeron-playground/Opentrail/compare/v0.0.11...v0.0.12) (2026-12-24)


### Features

* **db:** add the trades and positions tables ([#173](https://github.com/aeron-playground/Opentrail/issues/173)) ([90ee7cf](https://github.com/aeron-playground/Opentrail/commit/90ee7cf3452b6f07449b4b03dc4d0ca760dbef16))
* **indexer:** read trades, withdrawals, fees and rent ([#174](https://github.com/aeron-playground/Opentrail/issues/174)) ([ef5a962](https://github.com/aeron-playground/Opentrail/commit/ef5a962917987069b513513c84c51ef7b2549d9b))
* **indexer:** rebuild positions from the ledger ([#176](https://github.com/aeron-playground/Opentrail/issues/176)) ([f77cff4](https://github.com/aeron-playground/Opentrail/commit/f77cff44f74944112d16c39005e663450176b9e2))
* **indexer:** save trades and work out positions ([#175](https://github.com/aeron-playground/Opentrail/issues/175)) ([cba3ac3](https://github.com/aeron-playground/Opentrail/commit/cba3ac39764d76468b0f6d233a7e4e811dc524c4))

## [0.0.11](https://github.com/aeron-playground/Opentrail/compare/v0.0.10...v0.0.11) (2026-12-23)


### Features

* **api:** let holders sell a token that can't be bought ([#169](https://github.com/aeron-playground/Opentrail/issues/169)) ([74ee6a1](https://github.com/aeron-playground/Opentrail/commit/74ee6a19d94ae48b312f4d227da6945434da6228))
* **api:** pause trading with one switch ([#168](https://github.com/aeron-playground/Opentrail/issues/168)) ([bc8bed1](https://github.com/aeron-playground/Opentrail/commit/bc8bed16831d5bda8567f8ff181db2bcc804b551))
* **web:** ask for a second yes for a large price impact ([#171](https://github.com/aeron-playground/Opentrail/issues/171)) ([bad7046](https://github.com/aeron-playground/Opentrail/commit/bad70469438f6326cf6b42af679b81fe31e75458))
* **web:** keep enough SOL for the next trade ([#164](https://github.com/aeron-playground/Opentrail/issues/164)) ([9f7fcb7](https://github.com/aeron-playground/Opentrail/commit/9f7fcb78714085c409666806d60e041d1de6c25c))
* **web:** say when trading is paused, and let holders sell ([#170](https://github.com/aeron-playground/Opentrail/issues/170)) ([9f2e009](https://github.com/aeron-playground/Opentrail/commit/9f2e009ea8907c892dd47d82b15f2e8d3f3feda3))


### Bug fixes

* **api:** never take a trade whose price expired ([#165](https://github.com/aeron-playground/Opentrail/issues/165)) ([df7e952](https://github.com/aeron-playground/Opentrail/commit/df7e9529b0a073f9eef170e2fe7491c69c248b7a))

## [0.0.10](https://github.com/aeron-playground/Opentrail/compare/v0.0.9...v0.0.10) (2026-12-23)


### Features

* **api:** add the token account cost to quotes ([#157](https://github.com/aeron-playground/Opentrail/issues/157)) ([c2151d4](https://github.com/aeron-playground/Opentrail/commit/c2151d49b2af643c8ad1d7348f41b73213d8a4ac))
* **api:** say how large a trade can be ([#158](https://github.com/aeron-playground/Opentrail/issues/158)) ([70c92cd](https://github.com/aeron-playground/Opentrail/commit/70c92cd1f0c40b3c3afca5b96dcc1be80c9bbc67))
* **web:** confirm a trade ([#161](https://github.com/aeron-playground/Opentrail/issues/161)) ([547e3e8](https://github.com/aeron-playground/Opentrail/commit/547e3e8858b56fae88689895bacc38a652a32370))
* **web:** say on any page how a trade ended ([#162](https://github.com/aeron-playground/Opentrail/issues/162)) ([f760912](https://github.com/aeron-playground/Opentrail/commit/f760912d4eb888861496f3b9a596f9ed37753abd))
* **web:** sign a trade and follow it ([#159](https://github.com/aeron-playground/Opentrail/issues/159)) ([702136b](https://github.com/aeron-playground/Opentrail/commit/702136bec833f2b54376f633d2c05aeb173eabf0))

## [0.0.9](https://github.com/aeron-playground/Opentrail/compare/v0.0.8...v0.0.9) (2026-12-23)


### Features

* **api:** add a token to your balances ([#147](https://github.com/aeron-playground/Opentrail/issues/147)) ([d171d82](https://github.com/aeron-playground/Opentrail/commit/d171d82363c7d1e544db68e0c84b95a2edab6028))
* **web:** add the trade panel ([#151](https://github.com/aeron-playground/Opentrail/issues/151)) ([a452763](https://github.com/aeron-playground/Opentrail/commit/a452763ff00368da6e0cc7d66a65782a9137d5f2))
* **web:** work out trade amounts and prices ([#148](https://github.com/aeron-playground/Opentrail/issues/148)) ([e59378b](https://github.com/aeron-playground/Opentrail/commit/e59378bbe5f7f1af70dd6caee8496916bb7587c6))


### Bug fixes

* **api:** answer busy when a price would wait too long ([#146](https://github.com/aeron-playground/Opentrail/issues/146)) ([da870a3](https://github.com/aeron-playground/Opentrail/commit/da870a372fdc1e7bd8beb87130659a5df55b4a2c))
* **deps:** patch the axios and es-toolkit advisories ([#155](https://github.com/aeron-playground/Opentrail/issues/155)) ([442fb0b](https://github.com/aeron-playground/Opentrail/commit/442fb0bd1b0200d562adfbe928bb46ecf1e88ea9))


### Documentation

* **docs:** record how trades were checked without money ([#150](https://github.com/aeron-playground/Opentrail/issues/150)) ([331993a](https://github.com/aeron-playground/Opentrail/commit/331993ab97ac8357e4a2d1c8620ad5c81ead9ce4))

## [0.0.8](https://github.com/aeron-playground/Opentrail/compare/v0.0.7...v0.0.8) (2026-12-22)


### Features

* **api:** submit and follow a trade ([#143](https://github.com/aeron-playground/Opentrail/issues/143)) ([fc7505b](https://github.com/aeron-playground/Opentrail/commit/fc7505b1bf75820caea85eac95ad3743ab00fa4e))


### Bug fixes

* **api:** expire quotes before their transaction can ([#139](https://github.com/aeron-playground/Opentrail/issues/139)) ([dd997f8](https://github.com/aeron-playground/Opentrail/commit/dd997f8d620b9eebcd32e5e24e29414c9683159a))
* **server:** keep keys out of error logs ([#141](https://github.com/aeron-playground/Opentrail/issues/141)) ([f325a81](https://github.com/aeron-playground/Opentrail/commit/f325a815100c1c0c76e0dfa659a37cd405ed18eb))

## [0.0.7](https://github.com/aeron-playground/Opentrail/compare/v0.0.6...v0.0.7) (2026-12-22)


### Features

* **api:** add the groundwork for submitting trades ([#99](https://github.com/aeron-playground/Opentrail/issues/99)) ([9b9fed9](https://github.com/aeron-playground/Opentrail/commit/9b9fed901ca5638e7f87099ca1aeb43d076cce2c))
* **api:** add the groundwork for swap quotes ([#94](https://github.com/aeron-playground/Opentrail/issues/94)) ([d40455e](https://github.com/aeron-playground/Opentrail/commit/d40455ed7296b226ae75e0f14e0c6b3bff0f9051))
* **api:** add the platform fee settings and checks ([#92](https://github.com/aeron-playground/Opentrail/issues/92)) ([947ae85](https://github.com/aeron-playground/Opentrail/commit/947ae855121f77622f2edbd6d6079a0f883fa9f0))
* **api:** end a live sign-in when its token expires ([#97](https://github.com/aeron-playground/Opentrail/issues/97)) ([29fbf12](https://github.com/aeron-playground/Opentrail/commit/29fbf12c1f792380a362c1592b21d9882fb58c7f))
* **api:** get swap instructions from jupiter ([#90](https://github.com/aeron-playground/Opentrail/issues/90)) ([2e74027](https://github.com/aeron-playground/Opentrail/commit/2e740278fcff57677124524dd51f0a35962796a4))
* **api:** quote a trade with post /v1/swaps/quote ([#95](https://github.com/aeron-playground/Opentrail/issues/95)) ([da9a142](https://github.com/aeron-playground/Opentrail/commit/da9a142ea90224c0f77942eae005b8b39510211e))
* **solana:** build and check swap transactions ([#88](https://github.com/aeron-playground/Opentrail/issues/88)) ([17c5ab7](https://github.com/aeron-playground/Opentrail/commit/17c5ab79dd2435957b77804a3aa1f19fcd359293))


### Bug fixes

* **deps:** patch the next, sharp and source-map-js advisories ([#105](https://github.com/aeron-playground/Opentrail/issues/105)) ([587bf2f](https://github.com/aeron-playground/Opentrail/commit/587bf2fd11391a691d2b0636d922ec36079a0468))
* **deps:** patch the vite, hono, undici and ws advisories ([#131](https://github.com/aeron-playground/Opentrail/issues/131)) ([21b6950](https://github.com/aeron-playground/Opentrail/commit/21b695056b05082e50fb6b5024dffa100d13ee0b))
* **web:** close the live connection when a page is left ([#137](https://github.com/aeron-playground/Opentrail/issues/137)) ([ce6b03f](https://github.com/aeron-playground/Opentrail/commit/ce6b03fc8ed2d948b59ef38a79798a1af965dec4))
* **web:** upgrade the privy web sdk to 3.53.1 ([#133](https://github.com/aeron-playground/Opentrail/issues/133)) ([b62f8fd](https://github.com/aeron-playground/Opentrail/commit/b62f8fd308383b1c56ff0a87b839f4a867dd89ff))


### Documentation

* **docs:** record how trades use jupiter's swap instructions ([#85](https://github.com/aeron-playground/Opentrail/issues/85)) ([e1c888c](https://github.com/aeron-playground/Opentrail/commit/e1c888ce30760dd8fc98d7bc33600c72de9a1807))

## [0.0.6](https://github.com/aeron-playground/Opentrail/compare/v0.0.5...v0.0.6) (2026-09-30)


### Features

* **indexer:** check token safety and fill token stats ([#83](https://github.com/aeron-playground/Opentrail/issues/83)) ([a22a830](https://github.com/aeron-playground/Opentrail/commit/a22a8303d6e42a091d5cf2d02a712e0c3b1a8451))
* **web:** build the token page ([#80](https://github.com/aeron-playground/Opentrail/issues/80)) ([f15c8bd](https://github.com/aeron-playground/Opentrail/commit/f15c8bdcfe72db3f1af1e2c93989b8e12bc51ded))

## [0.0.5](https://github.com/aeron-playground/Opentrail/compare/v0.0.4...v0.0.5) (2026-09-30)


### Features

* **api:** serve tokens, prices and candles ([#73](https://github.com/aeron-playground/Opentrail/issues/73)) ([7a55dc6](https://github.com/aeron-playground/Opentrail/commit/7a55dc69893dfe194c885b2aec761fe1a9479a1c))
* **web:** build the explore page ([#76](https://github.com/aeron-playground/Opentrail/issues/76)) ([5084e36](https://github.com/aeron-playground/Opentrail/commit/5084e36d34ad70a093fbc30c5074f74dd9c9cc11))


### Bug fixes

* **deps:** upgrade next to 16.3.6 ([#78](https://github.com/aeron-playground/Opentrail/issues/78)) ([e7e0299](https://github.com/aeron-playground/Opentrail/commit/e7e02995be7244eb6c2b204faf1398ebc533687b))

## [0.0.4](https://github.com/aeron-playground/Opentrail/compare/v0.0.3...v0.0.4) (2026-09-29)


### Features

* **db:** add the token registry ([#66](https://github.com/aeron-playground/Opentrail/issues/66)) ([75bcfe6](https://github.com/aeron-playground/Opentrail/commit/75bcfe6ff862e55509e6c8c84e6870c75e9107b1))
* **indexer:** fetch price candles from geckoterminal ([#71](https://github.com/aeron-playground/Opentrail/issues/71)) ([5a50e3c](https://github.com/aeron-playground/Opentrail/commit/5a50e3c8867b1948ec5f15038c0e9a38163c66a5))
* **indexer:** refresh token prices and push them live ([#69](https://github.com/aeron-playground/Opentrail/issues/69)) ([55a21e9](https://github.com/aeron-playground/Opentrail/commit/55a21e999fc490e4d977f9aa3d08a451000835a2))

## [0.0.3](https://github.com/aeron-playground/Opentrail/compare/v0.0.2...v0.0.3) (2026-09-28)


### Features

* **api:** check privy sign-in and add get /v1/me ([#48](https://github.com/aeron-playground/Opentrail/issues/48)) ([e85422c](https://github.com/aeron-playground/Opentrail/commit/e85422c3b76d09604f440a2a3c45d10b7a1dccf2))
* **api:** let people choose a username ([#51](https://github.com/aeron-playground/Opentrail/issues/51)) ([bdd647d](https://github.com/aeron-playground/Opentrail/commit/bdd647d4846543d806163f1ed7da90b0cd483301))
* **api:** push live balance updates over a websocket ([#61](https://github.com/aeron-playground/Opentrail/issues/61)) ([d63a6ab](https://github.com/aeron-playground/Opentrail/commit/d63a6ab8546bd98358ebc333e7b7b1574077069a))
* **api:** show balances and a qr code on add funds ([#57](https://github.com/aeron-playground/Opentrail/issues/57)) ([3174363](https://github.com/aeron-playground/Opentrail/commit/3174363f2c2ef39d692c29524ca158febdf95ed9))
* **indexer:** record deposits from helius ([#59](https://github.com/aeron-playground/Opentrail/issues/59)) ([b967e91](https://github.com/aeron-playground/Opentrail/commit/b967e918a6c4be8061f7a2b7082a4df883da1e02))
* **web:** add onboarding and username and wallet settings ([#55](https://github.com/aeron-playground/Opentrail/issues/55)) ([3033005](https://github.com/aeron-playground/Opentrail/commit/30330059296a50c37642cb596ac2f5b56ffe6665))
* **web:** sign in and sign out with privy ([#53](https://github.com/aeron-playground/Opentrail/issues/53)) ([c98828f](https://github.com/aeron-playground/Opentrail/commit/c98828fb5c31f94b630209a8e9b2ce9015987fe3))

## [0.0.2](https://github.com/aeron-playground/Opentrail/compare/v0.0.1...v0.0.2) (2026-09-25)


### Features

* **api:** add api skeleton with health and openapi routes ([#20](https://github.com/aeron-playground/Opentrail/issues/20)) ([5d74349](https://github.com/aeron-playground/Opentrail/commit/5d74349387d471f544eb7c1e36af37b331f8cbeb))
* **docs:** add the docs site ([#37](https://github.com/aeron-playground/Opentrail/issues/37)) ([e03d8cd](https://github.com/aeron-playground/Opentrail/commit/e03d8cd2041c721e6ff0a64b48d8b4e7697fe11c))
* **docs:** publish the docs site with pull request previews ([#39](https://github.com/aeron-playground/Opentrail/issues/39)) ([dbd14e0](https://github.com/aeron-playground/Opentrail/commit/dbd14e055609a91bb04546d6ca2eafcdc0ba2a53))
* **format:** add the formatting library ([#43](https://github.com/aeron-playground/Opentrail/issues/43)) ([e171222](https://github.com/aeron-playground/Opentrail/commit/e1712221825944a8c225681da3d56f92fdb0c721))
* **indexer:** add indexer skeleton with webhooks and scheduler ([#27](https://github.com/aeron-playground/Opentrail/issues/27)) ([1b0c6b9](https://github.com/aeron-playground/Opentrail/commit/1b0c6b9112a1b8add02d04e49204798d859b6500))
* **pnl:** add the pnl engine and shared limits ([#42](https://github.com/aeron-playground/Opentrail/issues/42)) ([6550cc2](https://github.com/aeron-playground/Opentrail/commit/6550cc2e68862228a91520dd8ac2cb8702d36edb))
* **repo:** add docker images for the api and indexer ([#29](https://github.com/aeron-playground/Opentrail/issues/29)) ([7f635bb](https://github.com/aeron-playground/Opentrail/commit/7f635bbe8efebaa947e45d98afb575495c58e794))
* **web:** add the app shell and theme switch ([#33](https://github.com/aeron-playground/Opentrail/issues/33)) ([11ae92e](https://github.com/aeron-playground/Opentrail/commit/11ae92e9c0e7f6c0bf4c8aa645a70d1daac1dfbb))
* **web:** add the web app foundation with design tokens ([#32](https://github.com/aeron-playground/Opentrail/issues/32)) ([9e0a5d8](https://github.com/aeron-playground/Opentrail/commit/9e0a5d823cfd434ac6f927f3a34582cb8e5ce8cd))


### Documentation

* **docs:** add the first architecture decision records ([#38](https://github.com/aeron-playground/Opentrail/issues/38)) ([f4e78d8](https://github.com/aeron-playground/Opentrail/commit/f4e78d8ff6e3bf0223a2804958d2f5115ff10aed))
* **docs:** record the choice of @solana/kit for privy signing ([#46](https://github.com/aeron-playground/Opentrail/issues/46)) ([d3855ae](https://github.com/aeron-playground/Opentrail/commit/d3855aeebea40c56677f14c794c36a0eff3aa4e9))

## 0.0.1 (2026-09-24)


### Features

* **db:** add local postgres and users table ([#11](https://github.com/aeron-playground/Opentrail/issues/11)) ([6b075c7](https://github.com/aeron-playground/Opentrail/commit/6b075c749cfdcb6103e11d0d33eed54b3df382e4))


### Bug fixes

* **release:** start the first release at 0.0.1 ([#18](https://github.com/aeron-playground/Opentrail/issues/18)) ([b3be139](https://github.com/aeron-playground/Opentrail/commit/b3be139d78592af262d55ba792119ba11702662f))


### Documentation

* **repo:** add community and contribution files ([#9](https://github.com/aeron-playground/Opentrail/issues/9)) ([1387494](https://github.com/aeron-playground/Opentrail/commit/138749467d7933a79076fbbcb7cd74794f732356))
