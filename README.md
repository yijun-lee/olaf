# Olaf

**BUSAN BLOCKCHAIN HACKATHON 2026 제출작**

Olaf는 냉동수산물 도매상이 창고에 맡긴 재고로 운전자금을 빌리고 위탁판매할 수 있게 돕는 Solana 기반 웹 앱입니다. 구매자는 필요한 수량과 픽업 일정을 채팅으로 알려 견적을 받고, 창고 운영자는 입고 검수부터 출고와 인도 기록까지 관리합니다.

**공개 시연의 결제 토큰은 Circle의 Solana Devnet USDC입니다.** 판매자와 구매자는 Phantom 지갑으로 대출, 주문 예치, 상환과 정산에 필요한 거래에 서명합니다.

[공개 데모](https://olaf-busan.vercel.app/) · [해커톤 공식 페이지](https://solanabusan.com/) · [Solana Devnet 프로그램](https://explorer.solana.com/address/DZNFBupCJ8qzUMddQ8SorAAFuSthJdXEWsCMiZXgcBZE?cluster=devnet)

<img src="public/assets/olaf-hero.webp" alt="얼음 결정과 목도리를 두른 Olaf 마스코트" width="192">

## 무엇을 할 수 있나요?

- **검수된 재고로 대출과 위탁판매를 신청합니다.** 관리자가 품목, 규격, 수량을 확인해 보관증을 발행합니다. 대출을 신청한 판매자는 발행된 약정서를 확인하고 서명합니다. 위탁판매를 함께 신청했다면 판매 수량과 최저 단가도 함께 확정할 수 있습니다.
- **픽업 가능한 재고로 견적을 받습니다.** 구매자가 채팅에 품목, 수량, 픽업 일정과 단가 상한을 입력하면, Olaf가 보관 수량과 판매 위임 조건을 대조해 주문 가능한 견적을 만듭니다. 규격·창고·픽업 일정이 일치하면 최대 두 로트를 한 주문으로 묶을 수 있습니다.
- **예치부터 인수까지 거래 상태를 확인합니다.** 구매자가 주문 대금을 예치하고, 상환이 필요한 경우 판매자가 자기 지갑에서 상환합니다. 관리자가 출고를 승인해 인도를 기록하면 구매자가 인수를 확인하고, 예치된 판매 대금이 판매자에게 정산됩니다.

채팅은 거래에 필요한 조건을 모아 실행할 작업을 카드로 보여줍니다. 주문 금액과 수량은 서버의 거래 규칙으로 계산하고, 거래 서명은 해당 지갑의 사용자가 확인합니다. Devnet 모드에서는 보관증·재고·판매 위임과 픽업 일정을 Solana에서 조회하고, 채팅과 웹 장부는 PostgreSQL에 저장합니다.

## 화면과 역할

| 화면 | 경로 | 할 수 있는 일 |
| --- | --- | --- |
| 홈 | `/` | 서비스와 공개 시연 흐름을 살펴보고 판매자·구매자·관리자 화면으로 이동합니다. |
| 판매자 | `/seller` | 채팅으로 입고를 의뢰하고 발송을 신고합니다. 검수 결과, 대출 약정, 위탁 조건과 주문별 상환·정산 상태를 확인합니다. |
| 구매자 | `/buyer` | 판매 가능 재고와 픽업 일정을 기준으로 견적을 요청합니다. 주문서를 확인해 대금을 예치하고, 출고 승인 전 취소하거나 인도 후 인수를 확인합니다. |
| 관리자 | `/admin` | 판매자·품목·로트별 재고를 조회하고 입고 검수와 보관증 발행, 출고 승인, 인도를 처리합니다. 참고 시세와 구매자가 접수한 인수 이견도 확인합니다. |

공개 데모에서 관리자 화면은 `/admin/login`의 계정 인증을 거친 후, 미리 지정한 Phantom 지갑으로 검수·출고·인도에 서명합니다.

## 공개 Devnet 시연

[공개 데모](https://olaf-busan.vercel.app/)는 **40박스 입고 → 20박스 주문**을 기준으로 합니다. 최초 대출은 2.00, 구매 예치는 2.40, 출고 전 부분 상환은 1.00 Devnet USDC입니다. 구매자가 인수를 확인하면 예치된 2.40 Devnet USDC가 판매자에게 정산됩니다.

역할별 Phantom 지갑에 Solana Devnet 거래 수수료용 테스트 SOL을 준비합니다. 구매자는 결제에 사용할 Devnet USDC도 준비합니다. [Circle 테스트 토큰 받기](https://faucet.circle.com/)

## 로컬에서 실행하기

Git, npm, Node.js가 필요합니다. Node.js 24 LTS를 사용할 수 있으며, 프로젝트의 버전 범위는 **22.13 이상인 22.x 또는 23 이상**입니다. GitHub 저장소가 비공개이므로 처음 내려받을 때는 저장소 읽기 권한이 필요합니다.

```sh
git clone https://github.com/yijun-lee/olaf.git
cd olaf
npm ci
npm run dev
```

[http://127.0.0.1:3000](http://127.0.0.1:3000/)에서 앱을 엽니다. 기본 실행은 **로컬 시뮬레이션**입니다. 이 모드의 **모의 USDC**는 SQLite 장부에 기록되는 테스트 잔액으로, 예치·상환·정산을 장부의 잔액 변경으로 재현합니다. 각 역할 화면에서 **지갑 연결하기**를 누르면 브라우저가 테스트 지갑을 만듭니다.

판매자·구매자·관리자 화면은 같은 주소에서 각각 열어 두면 됩니다. 테스트 지갑은 브라우저에 남고 거래 장부는 기본적으로 `.olaf/demo.sqlite`에 저장됩니다. 다른 역할의 처리가 화면에 아직 보이지 않으면 해당 페이지를 새로고침합니다.

### 프로덕션 빌드로 실행하기

개발 서버를 종료한 뒤 다음 명령을 실행하고 같은 주소를 엽니다.

```sh
npm run build
npm start
```

기본 설정에서 `GET /api/demo`를 조회하면 로컬 시뮬레이션임을 확인할 수 있습니다.

```sh
curl -fsS http://127.0.0.1:3000/api/demo
# {"walletMode":"local","network":"simulation"}
```

## 로컬에서 거래 한 건 따라 하기

아래 예시는 장부를 처음 만든 상태를 기준으로 합니다. 기존 로컬 시연을 다시 시작하려면 관리자 화면의 **데모 초기화**를 사용할 수 있습니다.

1. **판매자** 화면을 연결하고 채팅에 “노르웨이산 냉동 통고등어 100박스를 맡기고 싶어요. 마리당 400~600g, 박스당 20kg입니다.”라고 입력합니다. 입고 의뢰에서 담보대출과 위탁판매를 선택하고, 최저 판매가를 박스당 1.10으로 지정한 뒤 발송을 신고합니다.
2. **관리자** 화면에서 해당 입고의 규격과 100박스를 검수하고 보관증을 발행합니다. **판매자** 화면에서 대출 약정과 위탁 조건을 확인해 서명하면 모의 USDC 50이 지급됩니다.
3. **구매자** 화면에서 “금요일 오전까지 고등어 30박스 필요해요. 박스당 1.20까지 가능해요.”라고 입력합니다. 해당 픽업 시간의 가능 수량은 20박스입니다. 견적을 선택하고 주문서를 확인해 모의 USDC 24를 예치합니다.
4. **판매자**가 모의 USDC 10을 상환합니다. **관리자**가 출고를 승인하고 인도를 기록하면, **구매자**가 인수를 확인합니다. 예치금 24가 판매자에게 정산되고 보관증에는 80박스가 남습니다.

## Vercel에서 Devnet 모드로 배포하기

이 저장소는 Vercel에서 실행하는 Next.js 웹 앱을 담고 있습니다. 배포 계정에는 GitHub 저장소 접근 권한이 필요합니다. Devnet에서는 사전에 초기화한 Olaf 프로그램과 USDC 금고에 웹 앱을 연결합니다. [Vercel 프로젝트 가져오기](https://vercel.com/docs/projects/managing-projects)

1. Vercel에서 `yijun-lee/olaf`를 가져옵니다. 프로젝트 루트는 저장소 최상위, 프레임워크는 **Next.js**, Node.js 버전은 **24.x**, 빌드 명령은 `npm run build`를 사용합니다. [Vercel Node.js 버전 안내](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)
2. 다음 서버 환경 변수를 배포 환경의 **Settings → Environment Variables**에 등록합니다. [환경 변수 예시](./.env.example) · [Vercel 환경 변수 안내](https://vercel.com/docs/environment-variables)
3. 배포 후 `/api/demo`에서 `{"walletMode":"phantom","network":"devnet"}`을 확인합니다. 이 응답으로 지갑·네트워크 모드를 확인한 뒤, 지정한 관리자 지갑으로 검수부터 인수까지 한 건을 실행해 DB와 온체인 거래를 점검합니다.

| 설정 | 환경 변수와 값 |
| --- | --- |
| 지갑과 RPC | `OLAF_WALLET_MODE=phantom`, `OLAF_SOLANA_CLUSTER=devnet`, `OLAF_CHAIN_RPC`에 HTTPS Devnet RPC 주소 |
| 프로그램과 토큰 | `OLAF_CHAIN_PROGRAM_ID`에 초기화한 Olaf 프로그램 주소를 넣습니다. 공개 시연의 `OLAF_CHAIN_MINT`는 Circle Solana Devnet USDC 민트인 `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`입니다. [Circle 공식 민트 주소](https://developers.circle.com/stablecoins/usdc-contract-addresses#testnet) |
| 역할별 지갑 | `OLAF_ADMIN_WALLET`에 프로그램의 관리자 공개 주소. 참가자를 제한하려면 `OLAF_SELLER_WALLETS`와 `OLAF_BUYER_WALLET`을 함께 지정합니다. 두 값을 비우면 판매자와 구매자는 각자 Phantom 지갑을 연결합니다. |
| 거래 장부 | `OLAF_DATABASE_URL` 또는 `DATABASE_URL`에 TLS PostgreSQL 연결 주소. `OLAF_DB_SCHEMA`에 Olaf 전용 스키마를 지정할 수 있습니다. DB 계정에는 스키마와 테이블 생성 권한이 필요합니다. |
| 관리자 인증 | `OLAF_ADMIN_USERNAME`, `OLAF_ADMIN_PASSWORD_HASH`, `OLAF_ADMIN_SESSION_SECRET` |

관리자 비밀번호 해시와 세션 키는 로컬에서 다음과 같이 생성합니다. 비밀번호는 12자 이상을 사용하고, 첫 명령 실행 후 비밀번호를 입력한 뒤 Enter, Ctrl+D를 누릅니다. 입력은 화면에 표시되지 않습니다.

```sh
(
  trap 'stty echo' EXIT
  stty -echo
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { hashAdminPassword } from "./lib/admin-auth.mjs";
    const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
    console.log(await hashAdminPassword(password));
  '
)
openssl rand -hex 32
```

첫 명령의 출력은 `OLAF_ADMIN_PASSWORD_HASH`, 두 번째 출력은 `OLAF_ADMIN_SESSION_SECRET`에 설정합니다. DB 연결 주소, 관리자 인증 값, API 키는 배포 환경 변수에서 관리하고, 지갑 개인 키는 서명하는 지갑에 보관합니다.

## 코드 구성

| 위치 | 역할 |
| --- | --- |
| [`app/`](./app) · [`components/`](./components) | Next.js 화면과 API, 역할별 채팅·거래 화면 |
| [`lib/agent.mjs`](./lib/agent.mjs) · [`lib/agent-quotes.mjs`](./lib/agent-quotes.mjs) | 한국어 거래 의도 파악, 견적과 로트 배정 |
| [`lib/ledger.mjs`](./lib/ledger.mjs) · [`lib/demo-store.mjs`](./lib/demo-store.mjs) | 거래 상태와 규칙, SQLite·PostgreSQL 저장 |
| [`lib/chain-local.mjs`](./lib/chain-local.mjs) · [`lib/chain-inventory.mjs`](./lib/chain-inventory.mjs) | Solana 거래 준비·검증, 온체인 재고와 픽업 가능 수량 조회 |

기본 채팅은 규칙 기반으로 동작합니다. 모델을 의도 분류에 사용하려면 `OLAF_AI_API_KEY`와 선택 사항인 `OLAF_AI_MODEL`을 설정합니다. 관리자 참고 시세는 `KAMIS_API_ID`와 `KAMIS_API_KEY`로 수입 냉동 통고등어 도매 시리즈를 조회하며, 조회할 수 없을 때는 기준월이 표시된 참고값을 보여줍니다. 대출액은 데모 평가 단가표로 계산합니다. 로컬에서 선택 기능을 사용하려면 `.env.example`을 `.env.local`로 복사해 필요한 값만 채웁니다. [환경 변수 예시](./.env.example) · [KAMIS Open API](https://www.kamis.or.kr/customer/reference/openapi_list.do?action=list)
