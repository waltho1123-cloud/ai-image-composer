import { connection } from 'next/server';
import LoginForm from '@/components/LoginForm';
import { isRegistrationOpen } from '@/lib/registration';

export default async function LoginPage() {
  // 等到有請求才讀環境變數，否則會在 build 時就固定成當時的值
  await connection();
  return <LoginForm registrationOpen={isRegistrationOpen()} />;
}
