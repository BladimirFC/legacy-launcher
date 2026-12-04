Legacy Launcher bundles a modified omp-cef 1.4.2 x86 client.dll (SHA-256 e15e1d61a3d22c67059892309f24265a10a7cdf638a1e8ffe0cefc6199c86198).
Upstream source: https://github.com/aurora-mp/omp-cef/tree/v1.4.2
The modification hides native chat while a visible interactive CEF overlay controls chat input, and restores the previous display mode when the last overlay closes. The runtime is otherwise downloaded from the pinned upstream release. Third-party license notices are included in this directory.
Corresponding modified source and rebuild instructions: https://github.com/BladimirFC/legacy-launcher/tree/v0.1.14/third-party/omp-cef-1.4.2
