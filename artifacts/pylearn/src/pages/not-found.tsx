import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

export default function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-gray-50">
      <Card className="w-full max-w-md mx-4">
        <CardContent className="pt-6">
          <div className="flex mb-4 gap-2">
            <AlertCircle className="h-8 w-8 text-red-500" />
            <h1 className="text-2xl font-bold text-gray-900">{t('not_found.title')}</h1>
          </div>

          <p className="mt-4 text-sm text-gray-600">
            {t('not_found.hint')}
          </p>
          <Button asChild className="mt-6 rounded-xl"><a href="/">{t('not_found.home')}</a></Button>
        </CardContent>
      </Card>
    </div>
  );
}
