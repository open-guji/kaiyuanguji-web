import { Metadata } from 'next';
import FeedbackRedirect from './FeedbackRedirect';

// 12-10 起反馈并入讨论区：/feedback 只做跳转，意见列表在 /discuss?board=…
export const metadata: Metadata = {
  title: '用户反馈',
  description: '查看开源古籍项目的用户反馈与处理进展。',
  alternates: { canonical: '/discuss?board=all' },
  robots: { index: false },
};

export default function FeedbackPage() {
  return <FeedbackRedirect />;
}
