import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

export function useCreateQuery(param: string) {
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (params.get("create") === param) setOpen(true);
  }, [params, param]);

  const openCreate = useCallback(() => setOpen(true), []);

  const closeCreate = useCallback(() => {
    setOpen(false);
    if (params.get("create") === param) {
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
  }, [params, param, setParams]);

  return [open, openCreate, closeCreate] as const;
}
