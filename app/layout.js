import './globals.css'
import './checkout.css'

export const metadata = {
  title: 'Olaf — 냉동 재고 금융',
  description: 'Olaf 테스트 환경에서 입고부터 담보대출, 위탁판매 및 정산까지 체험하세요.',
}

export default function RootLayout({ children }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  )
}
