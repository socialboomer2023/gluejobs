PY ?= python
DATA ?= demo-data

install:
	$(PY) -m pip install -r requirements.txt

test:            ## unit + end-to-end tests (several minutes)
	$(PY) -m pytest -q -W ignore tests

SIM ?= demo-sim-data

demo:            ## simulate 3 days of traffic in its OWN folder ($(SIM)), then run the whole ETL pipeline
	rm -rf $(SIM)
	$(PY) -m simulator.simulate --data_dir $(SIM)
	$(PY) -m etl.run_pipeline --lake_root $(SIM)/lake --config_path config/jurisdictions.json

api:             ## run the HTTP API with Swagger docs at http://127.0.0.1:8000/docs
	CASINO_ENV=dev CASINO_DATA_DIR=$(DATA) $(PY) -m uvicorn casino.api:app --reload --no-proxy-headers

clean:
	@echo "This deletes $(DATA) and $(SIM) (all demo accounts). Press Ctrl+C within 5 s to cancel."; sleep 5
	rm -rf $(DATA) $(SIM) .pytest_cache

create-staff:    ## make create-staff U=amira R=admin
	$(PY) tools/create_staff.py --username $(U) --role $(R)
