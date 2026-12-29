# Third-party software

The [MIT License](LICENSE) covers first-party platform source. The dependencies listed below retain their own licenses. This repository includes source, dependency references and notices. It omits installed packages, generated clients and compiled artifacts.

Versions come from the root importer in the pnpm lockfile and match the installed packages. The license column reflects each package’s declared license. The linked files reproduce the licenses and notices supplied at the root of each installed package.

## Dependencies

| Package | Locked version | Declared license | License and notice files |
| --- | --- | --- | --- |
| `@auth/prisma-adapter` | 2.11.3 | ISC | [LICENSE](notices/@auth/prisma-adapter/LICENSE) |
| `@prisma/client` | 6.19.3 | Apache-2.0 | [LICENSE](notices/@prisma/client/LICENSE) |
| `bcryptjs` | 3.0.3 | BSD-3-Clause | [LICENSE](notices/bcryptjs/LICENSE) |
| `lucide-react` | 0.554.0 | ISC | [LICENSE](notices/lucide-react/LICENSE) |
| `next` | 16.5.3 | MIT | [license.md](notices/next/license.md) |
| `next-auth` | 5.0.0-beta.30 | ISC | [LICENSE](notices/next-auth/LICENSE) |
| `prisma` | 6.19.3 | Apache-2.0 | [LICENSE](notices/prisma/LICENSE) |
| `react` | 19.3.1 | MIT | [LICENSE](notices/react/LICENSE) |
| `react-dom` | 19.3.1 | MIT | [LICENSE](notices/react-dom/LICENSE) |
| `sharp` | 0.35.6 | Apache-2.0 | [LICENSE](notices/sharp/LICENSE) |
| `stripe` | 20.4.1 | MIT | [LICENSE](notices/stripe/LICENSE) |
| `zod` | 4.6.7 | MIT | [LICENSE](notices/zod/LICENSE) |

## Development dependencies

| Package | Locked version | Declared license | License and notice files |
| --- | --- | --- | --- |
| `@tailwindcss/postcss` | 4.3.5 | MIT | [LICENSE](notices/@tailwindcss/postcss/LICENSE) |
| `@types/bcryptjs` | 2.4.6 | MIT | [LICENSE](notices/@types/bcryptjs/LICENSE) |
| `@types/node` | 24.19.5 | MIT | [LICENSE](notices/@types/node/LICENSE) |
| `@types/react` | 19.3.4 | MIT | [LICENSE](notices/@types/react/LICENSE) |
| `@types/react-dom` | 19.3.0 | MIT | [LICENSE](notices/@types/react-dom/LICENSE) |
| `tailwindcss` | 4.3.5 | MIT | [LICENSE](notices/tailwindcss/LICENSE) |
| `tsx` | 4.23.16 | MIT | [LICENSE](notices/tsx/LICENSE) |
| `typescript` | 5.9.3 | Apache-2.0 | [LICENSE.txt](notices/typescript/LICENSE.txt), [ThirdPartyNoticeText.txt](notices/typescript/ThirdPartyNoticeText.txt) |
| `vitest` | 4.1.12 | MIT | [LICENSE.md](notices/vitest/LICENSE.md) |

## Distribution scope

Lucide React’s license file also includes the MIT terms for portions derived from Feather. The TypeScript and Vitest files include notices for bundled components.

This inventory covers the direct dependencies of the source distribution. The Next.js package also contains 130 nested license files and two `third-party-libraries.md` files under `dist/`. Before distributing installed packages, build output, binaries, or container images, identify the transitive and bundled components actually shipped and include their applicable license and notice files.

The local dependency inventory also found Lightning CSS (MPL-2.0), caniuse-lite data (CC-BY-4.0), graceful-fs (BlueOak-1.0.0) and a platform-specific sharp libvips package (LGPL-3.0-or-later with additional component notices in its README). Check the actual target platform, optional packages, native libraries, generated code and client chunks before distributing a build. Review the corresponding attribution, source and relinking requirements for components included in that artifact. This source inventory does not certify a binary distribution.
