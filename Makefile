# Velxio local build helpers
.PHONY: frontend backend-test frontend-test build-linux build-windows-docs clean

frontend:
	cd frontend && VITE_LOCAL_BUILD=true npm run build:docker

backend-test:
	cd backend && .venv/bin/python -m pytest tests/test_local -q

frontend-test:
	cd frontend && npx vitest run src/__tests__/local-unlock.test.ts src/__tests__/gated-sensors.test.ts

build-linux:
	./build-exe.sh

build-windows-docs:
	@echo "On Windows run: powershell -ExecutionPolicy Bypass -File .\\build-exe.ps1"
	@echo "CI builds it with .github/workflows/build-windows.yml and uploads dist\\velxio.exe"

clean:
	rm -rf build dist
